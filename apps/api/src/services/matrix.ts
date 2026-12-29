import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { withTransaction } from "../lib/transaction.js";

const ROOT_MEMBER_USER_ID = "LT0000001";
const MAX_TREE_DEPTH = 1000;

export class MatrixError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "MatrixError";
  }
}

type MatrixNodeData = {
  id: string;
  userId: string;
  parentId: string | null;
  side: string | null;
  sequenceNo: number;
};

type PlacementOrderState = {
  id: string;
  userId: string;
  status: string;
  activatedAt: Date | null;
  refundEligibleUntil: Date | null;
  refundClosedAt: Date | null;
  refundHoldUntil: Date | null;
  hasOpenRefund: number | bigint;
};

function hasOpenStarterRefund(
  order: Pick<
    PlacementOrderState,
    "hasOpenRefund" | "refundClosedAt" | "refundEligibleUntil" | "refundHoldUntil"
  >,
  now: Date,
) {
  return (
    Number(order.hasOpenRefund) > 0 ||
    (order.refundClosedAt === null &&
      ((order.refundEligibleUntil !== null && order.refundEligibleUntil > now) ||
        (order.refundHoldUntil !== null && order.refundHoldUntil > now)))
  );
}

function createId() {
  return randomUUID().replaceAll("-", "").slice(0, 30);
}

function validateTier(tier: number) {
  if (!Number.isInteger(tier) || tier < 1 || tier > 4) {
    throw new MatrixError(400, "Matrix tier must be between 1 and 4");
  }
}

function validateDepth(depth: number) {
  if (!Number.isInteger(depth) || depth < 0 || depth > MAX_TREE_DEPTH) {
    throw new MatrixError(400, "Tree depth is outside the supported range");
  }
}

async function findTreeRoot(tier: number, memberId?: string) {
  const root = await prisma.matrixNode.findFirst({
    where: {
      tier,
      user: memberId ? { id: memberId } : { userId: ROOT_MEMBER_USER_ID },
    },
    select: {
      id: true,
      userId: true,
      parentId: true,
      side: true,
      sequenceNo: true,
      user: { select: { userId: true } },
    },
  });
  if (root && !memberId && root.user.userId !== ROOT_MEMBER_USER_ID) {
    throw new Error(`Matrix tier ${tier} has an invalid company root`);
  }
  return root;
}

async function isInSubtree(tier: number, rootId: string, nodeId: string) {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    WITH RECURSIVE scoped_tree AS (
      SELECT id, 0 AS depth
      FROM matrix_nodes
      WHERE tier = ${tier} AND id = ${rootId}
      UNION ALL
      SELECT child.id, scoped_tree.depth + 1
      FROM matrix_nodes child
      INNER JOIN scoped_tree ON child.parent_id = scoped_tree.id
      WHERE child.tier = ${tier} AND scoped_tree.depth < ${MAX_TREE_DEPTH}
    )
    SELECT id FROM scoped_tree WHERE id = ${nodeId} LIMIT 1
  `;
  return rows.length > 0;
}

export async function getMatrixTreeSummary(tier: number, memberId?: string) {
  validateTier(tier);
  const root = await findTreeRoot(tier, memberId);
  if (!root) return { tier, root: null, totalMembers: 0, depth: 0 };

  const rows = await prisma.$queryRaw<Array<{ totalMembers: bigint; depth: number | null }>>`
    WITH RECURSIVE scoped_tree AS (
      SELECT id, 0 AS depth
      FROM matrix_nodes
      WHERE tier = ${tier} AND id = ${root.id}
      UNION ALL
      SELECT child.id, scoped_tree.depth + 1
      FROM matrix_nodes child
      INNER JOIN scoped_tree ON child.parent_id = scoped_tree.id
      WHERE child.tier = ${tier} AND scoped_tree.depth < ${MAX_TREE_DEPTH}
    )
    SELECT COUNT(*) AS totalMembers, MAX(depth) AS depth
    FROM scoped_tree
  `;

  return {
    tier,
    root: {
      id: root.id,
      userId: root.user.userId,
      sequenceNo: root.sequenceNo,
      parentId: root.parentId,
      side: root.side,
    },
    totalMembers: Number(rows[0]?.totalMembers ?? 0),
    depth: Number(rows[0]?.depth ?? 0),
  };
}

export async function getMatrixQueueHold(tier: number, now = new Date()) {
  validateTier(tier);
  if (tier !== 1) return null;
  const activations = await prisma.order.findMany({
    where: {
      status: "paid",
      activatedAt: { not: null, lte: now },
      package: { level: 1 },
      user: { matrixNodes: { none: { tier: 1 } } },
    },
    orderBy: [{ activatedAt: "asc" }, { id: "asc" }],
    take: 10_000,
    select: {
      id: true,
      activatedAt: true,
      refundEligibleUntil: true,
      refundClosedAt: true,
      refundHoldUntil: true,
      user: { select: { userId: true } },
      refunds: {
        where: { status: "requested" },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { id: true, createdAt: true },
      },
    },
  });
  for (const activation of activations) {
    const pendingRefund = activation.refunds[0] ?? null;
    const state: PlacementOrderState = {
      id: activation.id,
      userId: activation.user.userId,
      status: "paid",
      activatedAt: activation.activatedAt,
      refundEligibleUntil: activation.refundEligibleUntil,
      refundClosedAt: activation.refundClosedAt,
      refundHoldUntil: activation.refundHoldUntil,
      hasOpenRefund: pendingRefund ? 1 : 0,
    };
    if (!hasOpenStarterRefund(state, now)) continue;
    const activeDeadlines = [activation.refundEligibleUntil, activation.refundHoldUntil].filter(
      (deadline): deadline is Date => deadline !== null && deadline > now,
    );
    return {
      activationOrderId: activation.id,
      userId: activation.user.userId,
      reason: pendingRefund ? "pending_refund" : "refund_request_window",
      refundId: pendingRefund?.id ?? null,
      refundRequestedAt: pendingRefund?.createdAt ?? null,
      availableAt: pendingRefund
        ? null
        : (activeDeadlines.sort((left, right) => right.getTime() - left.getTime())[0] ?? null),
    };
  }
  return null;
}

export async function getMatrixTreeLevel(tier: number, depth: number, memberId?: string) {
  validateTier(tier);
  validateDepth(depth);
  const root = await findTreeRoot(tier, memberId);
  if (!root) return { tier, depth, nodes: [] };
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      userId: string;
      parentId: string | null;
      side: string | null;
      sequenceNo: bigint | number;
      depth: number;
    }>
  >`
    WITH RECURSIVE scoped_tree AS (
      SELECT id, user_id, parent_id, side, sequence_no, 0 AS depth
      FROM matrix_nodes
      WHERE tier = ${tier} AND id = ${root.id}
      UNION ALL
      SELECT child.id, child.user_id, child.parent_id, child.side,
             child.sequence_no, scoped_tree.depth + 1
      FROM matrix_nodes child
      INNER JOIN scoped_tree ON child.parent_id = scoped_tree.id
      WHERE child.tier = ${tier} AND scoped_tree.depth < ${MAX_TREE_DEPTH}
    )
    SELECT scoped_tree.id, users.user_id AS userId, scoped_tree.parent_id AS parentId,
           scoped_tree.side, scoped_tree.sequence_no AS sequenceNo, scoped_tree.depth
    FROM scoped_tree
    INNER JOIN users ON users.id = scoped_tree.user_id
    WHERE scoped_tree.depth = ${depth}
    ORDER BY scoped_tree.sequence_no
  `;
  return {
    tier,
    depth,
    nodes: rows.map((node) => ({ ...node, sequenceNo: Number(node.sequenceNo) })),
  };
}

export async function getMatrixNodeChildren(tier: number, nodeId: string, memberId?: string) {
  validateTier(tier);
  const root = await findTreeRoot(tier, memberId);
  if (!root || (memberId && !(await isInSubtree(tier, root.id, nodeId)))) {
    throw new MatrixError(404, "Matrix node not found");
  }
  const node = await prisma.matrixNode.findFirst({
    where: { id: nodeId, tier },
    select: { id: true },
  });
  if (!node) throw new MatrixError(404, "Matrix node not found");

  const children = await prisma.matrixNode.findMany({
    where: { tier, parentId: nodeId },
    orderBy: { side: "asc" },
    select: {
      id: true,
      parentId: true,
      side: true,
      sequenceNo: true,
      user: { select: { userId: true } },
    },
  });
  const mappedChildren = children.map((child) => ({
    id: child.id,
    userId: child.user.userId,
    parentId: child.parentId,
    side: child.side,
    sequenceNo: child.sequenceNo,
  }));
  return {
    nodeId,
    left: mappedChildren.find((child) => child.side === "left") ?? null,
    right: mappedChildren.find((child) => child.side === "right") ?? null,
  };
}

export async function searchMatrixTree(tier: number, userId: string, memberId?: string) {
  validateTier(tier);
  const root = await findTreeRoot(tier, memberId);
  if (!root) return { path: [] };
  const found = await prisma.matrixNode.findFirst({
    where: {
      tier,
      user: { userId },
    },
    select: { id: true },
  });
  if (!found || (memberId && !(await isInSubtree(tier, root.id, found.id)))) {
    return { path: [] };
  }

  const path: Array<{
    id: string;
    userId: string;
    sequenceNo: number;
    parentId: string | null;
    side: string | null;
  }> = [];
  let currentId: string | null = found.id;
  while (currentId) {
    const node: {
      id: string;
      parentId: string | null;
      side: string | null;
      sequenceNo: number;
      user: { userId: string };
    } | null = await prisma.matrixNode.findFirst({
      where: { id: currentId, tier },
      select: {
        id: true,
        parentId: true,
        side: true,
        sequenceNo: true,
        user: { select: { userId: true } },
      },
    });
    if (!node) throw new Error(`Matrix node ${currentId} disappeared while resolving its path`);
    path.push({
      id: node.id,
      userId: node.user.userId,
      sequenceNo: node.sequenceNo,
      parentId: node.parentId,
      side: node.side,
    });
    if (node.id === root.id) break;
    currentId = node.parentId;
  }
  if (path.at(-1)?.id !== root.id) return { path: [] };
  return { path: path.reverse() };
}

function findOpenSlot(startId: string, childrenByParent: Map<string, MatrixNodeData[]>) {
  const queue = [startId];
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const parentId = queue[cursor];
    if (!parentId) continue;
    const children = childrenByParent.get(parentId) ?? [];
    const left = children.find((child) => child.side === "left");
    const right = children.find((child) => child.side === "right");
    if (!left) return { parentId, side: "left" };
    if (!right) return { parentId, side: "right" };
    queue.push(left.id, right.id);
  }
  throw new Error(`Could not find a free position below matrix node ${startId}`);
}

function addNodeToIndexes(
  node: MatrixNodeData,
  nodesByUser: Map<string, MatrixNodeData>,
  nodesBySequence: Map<number, MatrixNodeData>,
  childrenByParent: Map<string, MatrixNodeData[]>,
) {
  nodesByUser.set(node.userId, node);
  nodesBySequence.set(node.sequenceNo, node);
  if (node.parentId) {
    const siblings = childrenByParent.get(node.parentId) ?? [];
    siblings.push(node);
    childrenByParent.set(node.parentId, siblings);
  }
}

async function placeTier(tier: number, now: Date) {
  return withTransaction(prisma, async (transaction) => {
    const roots = await transaction.$queryRaw<Array<{ id: string; userId: string }>>`
      SELECT matrix_node.id, matrix_node.user_id AS userId
      FROM matrix_nodes matrix_node
      INNER JOIN users ON users.id = matrix_node.user_id
      WHERE matrix_node.tier = ${tier}
        AND matrix_node.sequence_no = 1
        AND users.user_id = ${ROOT_MEMBER_USER_ID}
      FOR UPDATE
    `;
    if (roots.length !== 1) throw new Error(`Matrix tier ${tier} must have exactly one root node`);

    const candidates = await transaction.order.findMany({
      where: {
        status: "paid",
        activatedAt: { not: null },
        package: { level: tier },
        user: { matrixNodes: { none: { tier } } },
      },
      orderBy: [{ activatedAt: "asc" }, { id: "asc" }],
      take: 10_000,
      select: {
        id: true,
        userId: true,
        activatedAt: true,
      },
    });
    if (candidates.length === 0) return 0;

    const users =
      tier === 1
        ? await transaction.user.findMany({
            select: { id: true, userId: true, sponsorId: true },
          })
        : [];
    const usersById = new Map(users.map((user) => [user.id, user]));
    const userIds = new Set(candidates.map(({ userId }) => userId));
    if (tier === 1) {
      for (const candidate of candidates) {
        let sponsorId = usersById.get(candidate.userId)?.sponsorId ?? null;
        const visitedSponsors = new Set<string>();
        while (sponsorId) {
          if (sponsorId === candidate.userId) break;
          if (visitedSponsors.has(sponsorId)) {
            throw new Error(`Sponsor chain for ${candidate.userId} contains a cycle`);
          }
          visitedSponsors.add(sponsorId);
          userIds.add(sponsorId);
          const sponsor = usersById.get(sponsorId);
          if (!sponsor || sponsor.sponsorId === sponsorId) break;
          sponsorId = sponsor.sponsorId;
        }
      }
    }

    const orderedUserIds = [...userIds].sort();
    const orderIds = candidates.map(({ id }) => id).sort();
    await transaction.$queryRaw(
      Prisma.sql`SELECT id FROM users WHERE id IN (${Prisma.join(orderedUserIds)}) ORDER BY id FOR UPDATE`,
    );
    await transaction.$queryRaw(
      Prisma.sql`SELECT id FROM orders WHERE id IN (${Prisma.join(orderIds)}) ORDER BY id FOR UPDATE`,
    );
    const orderStates = await transaction.$queryRaw<PlacementOrderState[]>(
      Prisma.sql`SELECT order_row.id, order_row.user_id AS userId, order_row.status,
          order_row.activated_at AS activatedAt,
          order_row.refund_eligible_until AS refundEligibleUntil,
          order_row.refund_closed_at AS refundClosedAt,
          order_row.refund_hold_until AS refundHoldUntil,
          EXISTS (
            SELECT 1 FROM refunds
            WHERE order_id = order_row.id AND status = 'requested'
          ) AS hasOpenRefund
        FROM orders order_row
        WHERE order_row.id IN (${Prisma.join(orderIds)})
        FOR UPDATE`,
    );
    const starterOrders =
      tier === 1
        ? await transaction.$queryRaw<PlacementOrderState[]>(
            Prisma.sql`SELECT order_row.id, order_row.user_id AS userId, order_row.status,
                order_row.activated_at AS activatedAt,
                order_row.refund_eligible_until AS refundEligibleUntil,
                order_row.refund_closed_at AS refundClosedAt,
                order_row.refund_hold_until AS refundHoldUntil,
                EXISTS (
                  SELECT 1 FROM refunds
                  WHERE refunds.order_id = order_row.id AND refunds.status = 'requested'
                ) AS hasOpenRefund
              FROM orders order_row
              INNER JOIN packages ON packages.id = order_row.package_id
              WHERE order_row.user_id IN (${Prisma.join(orderedUserIds)})
                AND packages.level = 1
                AND order_row.activated_at IS NOT NULL
              ORDER BY order_row.user_id, order_row.activated_at DESC, order_row.id DESC
              FOR UPDATE`,
          )
        : [];
    const starterOrdersByUser = new Map<string, PlacementOrderState>();
    for (const order of starterOrders) {
      if (!starterOrdersByUser.has(order.userId)) starterOrdersByUser.set(order.userId, order);
    }
    const orderStatesById = new Map([
      ...orderStates.map((order) => [order.id, order] as const),
      ...starterOrders.map((order) => [order.id, order] as const),
    ]);

    const existing = await transaction.matrixNode.findMany({
      where: { tier },
      orderBy: { sequenceNo: "asc" },
      select: { id: true, userId: true, parentId: true, side: true, sequenceNo: true },
    });
    const nodesByUser = new Map<string, MatrixNodeData>();
    const nodesBySequence = new Map<number, MatrixNodeData>();
    const childrenByParent = new Map<string, MatrixNodeData[]>();
    for (const node of existing) {
      addNodeToIndexes(node, nodesByUser, nodesBySequence, childrenByParent);
    }

    let nextSequenceNo =
      [...nodesBySequence.keys()].reduce(
        (maximum, sequenceNo) => Math.max(maximum, sequenceNo),
        0,
      ) + 1;
    let placed = 0;
    const pendingNodes: Array<MatrixNodeData & { tier: number; createdAt: Date }> = [];
    const rootNodeResult = nodesByUser.get(roots[0]!.userId);
    if (!rootNodeResult) throw new Error(`Matrix tier ${tier} has no placed company root`);
    const rootNode: MatrixNodeData = rootNodeResult;

    function nearestPlacedUpline(userId: string | null) {
      let currentId = userId;
      const visited = new Set<string>();
      while (currentId) {
        if (visited.has(currentId)) {
          throw new Error(`Sponsor chain for ${userId} contains a cycle`);
        }
        visited.add(currentId);
        const placedNode = nodesByUser.get(currentId);
        if (placedNode) return placedNode;
        const currentUser = usersById.get(currentId);
        if (!currentUser) throw new Error(`Sponsor ${currentId} was not found`);
        if (currentUser.sponsorId === currentId) return rootNode;
        currentId = currentUser.sponsorId;
      }
      return rootNode;
    }

    const visitingSponsors = new Set<string>();
    function placeStarterMember(userId: string): MatrixNodeData | null {
      const placedNode = nodesByUser.get(userId);
      if (placedNode) return placedNode;
      const activation = starterOrdersByUser.get(userId);
      if (
        !activation ||
        activation.status !== "paid" ||
        !activation.activatedAt ||
        activation.activatedAt > now ||
        hasOpenStarterRefund(activation, now)
      ) {
        return null;
      }
      if (visitingSponsors.has(userId)) {
        throw new Error(`Sponsor chain for ${userId} contains a cycle`);
      }
      const member = usersById.get(userId);
      if (!member) throw new Error(`Member ${userId} was not found`);

      visitingSponsors.add(userId);
      let parent: MatrixNodeData | null;
      try {
        const sponsorId = member.sponsorId;
        if (!sponsorId || sponsorId === userId) {
          parent = rootNode;
        } else {
          const sponsorNode = nodesByUser.get(sponsorId);
          if (sponsorNode) {
            parent = sponsorNode;
          } else {
            const sponsor = usersById.get(sponsorId);
            if (!sponsor) throw new Error(`Sponsor ${sponsorId} was not found`);
            const sponsorActivation = starterOrdersByUser.get(sponsorId);
            if (sponsorActivation?.status === "paid") {
              parent = hasOpenStarterRefund(sponsorActivation, now)
                ? null
                : (placeStarterMember(sponsorId) ?? null);
            } else {
              parent = nearestPlacedUpline(sponsor.sponsorId);
            }
          }
        }
      } finally {
        visitingSponsors.delete(userId);
      }
      if (!parent) return null;

      const slot = findOpenSlot(parent.id, childrenByParent);
      const node: MatrixNodeData = {
        id: createId(),
        userId,
        parentId: slot.parentId,
        side: slot.side,
        sequenceNo: nextSequenceNo,
      };
      pendingNodes.push({ ...node, tier, createdAt: now });
      addNodeToIndexes(node, nodesByUser, nodesBySequence, childrenByParent);
      nextSequenceNo += 1;
      placed += 1;
      return node;
    }

    for (const candidate of candidates) {
      if (nodesByUser.has(candidate.userId)) continue;
      const order = orderStatesById.get(candidate.id);
      if (!order || order.status !== "paid" || !order.activatedAt) continue;

      if (tier === 1) {
        const latestStarter = starterOrdersByUser.get(candidate.userId);
        if (latestStarter?.id === candidate.id && !hasOpenStarterRefund(latestStarter, now)) {
          placeStarterMember(candidate.userId);
        }
      } else {
        const parent = nodesBySequence.get(Math.floor(nextSequenceNo / 2));
        if (!parent)
          throw new Error(`Matrix tier ${tier} has no parent at position ${nextSequenceNo}`);
        const slot = {
          parentId: parent.id,
          side: nextSequenceNo % 2 === 0 ? "left" : "right",
        };
        const node: MatrixNodeData = {
          id: createId(),
          userId: candidate.userId,
          parentId: slot.parentId,
          side: slot.side,
          sequenceNo: nextSequenceNo,
        };
        pendingNodes.push({ ...node, tier, createdAt: now });
        addNodeToIndexes(node, nodesByUser, nodesBySequence, childrenByParent);
        nextSequenceNo += 1;
        placed += 1;
      }
    }
    if (pendingNodes.length > 0) {
      await transaction.matrixNode.createMany({ data: pendingNodes });
    }
    return placed;
  });
}

export async function processMatrixPlacements(now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw new Error("Matrix placement time must be valid");
  const placedByTier: Record<number, number> = {};
  for (const tier of [1, 2, 3, 4]) {
    placedByTier[tier] = await placeTier(tier, now);
  }
  return {
    placed: Object.values(placedByTier).reduce((total, count) => total + count, 0),
    placedByTier,
  };
}
