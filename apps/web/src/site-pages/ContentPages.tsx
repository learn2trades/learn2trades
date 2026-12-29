import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { Dialog } from "../components/ui/Dialog";
import { apiBase, fetchCsrf, fetchSession } from "./AccountPages";
import { AdminAlert } from "./AdminAlert";

const LIBRARY_VIDEO_WATERMARK = "Learn 2 Trades";

type MaterialType = "EBOOK" | "VIDEO";

type ContentItem = {
  id: string;
  type: MaterialType;
  title: string;
  createdAt: string;
  assignedPackage: { level: number; name: string } | null;
};

type AdminPackage = {
  id: string;
  level: number;
  name: string;
  materials: Omit<ContentItem, "assignedPackage">[];
};

type MemberPackage = {
  level: number;
  name: string;
  pricePaise: number;
  gstRate: number;
  owned: boolean;
  canPurchase: boolean;
  materials: { type: MaterialType; title: string }[];
};

type LibraryMaterial = {
  id: string;
  type: MaterialType;
  title: string;
  packageLevel: number;
  packageName: string;
  activatedAt: string | null;
  refundWarning: boolean;
};

const ebookLimits: Record<number, number> = { 1: 3, 2: 6, 3: 3, 4: 6 };

async function readError(response: Response) {
  const result: unknown = await response.json();
  if (
    typeof result === "object" &&
    result !== null &&
    "error" in result &&
    typeof result.error === "object" &&
    result.error !== null &&
    "message" in result.error &&
    typeof result.error.message === "string"
  ) {
    return result.error.message;
  }
  return "The request could not be completed.";
}

async function sendContentRequest(path: string, options: RequestInit = {}) {
  const csrfToken = await fetchCsrf();
  const response = await fetch(`${apiBase()}${path}`, {
    ...options,
    credentials: "include",
    headers: {
      ...options.headers,
      "X-CSRF-Token": csrfToken,
    },
  });
  if (!response.ok) {
    throw new Error(await readError(response));
  }
  return response;
}

export function MemberPackagesPage() {
  const [packages, setPackages] = useState<MemberPackage[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [authorized, setAuthorized] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then(async (session) => {
        if (!active) return;
        if (!session) {
          navigate("/login", { replace: true });
          return;
        }
        if (session.role !== "member") {
          navigate("/admin", { replace: true });
          return;
        }
        setAuthorized(true);
        const response = await fetch(`${apiBase()}/packages`, { credentials: "include" });
        if (!response.ok) throw new Error(await readError(response));
        const result = (await response.json()) as { packages: MemberPackage[] };
        if (active) setPackages(result.packages);
      })
      .catch((requestError: unknown) => {
        if (active) {
          setError(
            requestError instanceof Error ? requestError.message : "Unable to load packages",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [navigate]);

  return (
    <main className="account-page section-shell content-page">
      <section className="account-card content-card member-packages-card">
        <p className="eyebrow">Your learning path</p>
        <h1>Packages</h1>
        <p>See every package, its full price, and the next package available to your account.</p>
        <Link className="button button--secondary" to="/dashboard/library">
          Open your library
        </Link>
        {!authorized && loading ? <p role="status">Checking session…</p> : null}
        {error ? (
          <p className="content-message content-message--error" role="alert">
            {error}
          </p>
        ) : null}
        {loading && authorized ? <p role="status">Loading packages…</p> : null}
        {!loading && !error ? (
          <div className="member-package-grid">
            {packages.map((item) => (
              <article className="member-package-card" key={item.level}>
                <div className="content-row">
                  <div>
                    <p className="eyebrow">Level {item.level}</p>
                    <h2>{item.name}</h2>
                  </div>
                  <span
                    className={`package-status${item.canPurchase ? " package-status--next" : ""}`}
                  >
                    {item.owned ? "Owned" : item.canPurchase ? "Next package" : "Locked"}
                  </span>
                </div>
                <p className="member-package-price">
                  Rs. {(item.pricePaise / 100).toLocaleString("en-IN")}
                </p>
                <p className="tax-note">Full price, including {item.gstRate}% GST</p>
                <ul className="content-material-list">
                  {item.materials.map((material, index) => (
                    <li key={`${material.type}-${material.title}-${index}`}>
                      <span>{material.type === "EBOOK" ? "eBook" : "Video"}</span>
                      <strong>{material.title}</strong>
                    </li>
                  ))}
                  {item.materials.length === 0 ? (
                    <li>Content details will be added soon.</li>
                  ) : null}
                </ul>
                {item.canPurchase ? (
                  <>
                    <p className="content-note">
                      This is the only package currently eligible for purchase. Activate it from
                      your Main wallet.
                    </p>
                    <Link className="button button--secondary" to="/dashboard/wallet">
                      Activate from Main wallet
                    </Link>
                  </>
                ) : !item.owned ? (
                  <p className="content-note">
                    Purchase the previous package first to unlock this level.
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        ) : null}
        <Link className="button button--secondary" to="/dashboard">
          Back to dashboard
        </Link>
      </section>
    </main>
  );
}

export function MemberLibraryPage() {
  const [materials, setMaterials] = useState<LibraryMaterial[]>([]);
  const [pendingMaterial, setPendingMaterial] = useState<LibraryMaterial | null>(null);
  const [activeVideo, setActiveVideo] = useState<{
    material: LibraryMaterial;
    src: string;
  } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then(async (session) => {
        if (!active) return;
        if (!session) {
          navigate("/login", { replace: true });
          return;
        }
        if (session.role !== "member") {
          navigate("/admin", { replace: true });
          return;
        }
        setAuthorized(true);
        const response = await fetch(`${apiBase()}/library`, { credentials: "include" });
        if (!response.ok) throw new Error(await readError(response));
        const result = (await response.json()) as { materials: LibraryMaterial[] };
        if (active) setMaterials(result.materials);
      })
      .catch((requestError: unknown) => {
        if (active) {
          setError(
            requestError instanceof Error ? requestError.message : "Unable to load your library",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [navigate]);

  async function requestAccess(material: LibraryMaterial, confirm: boolean) {
    setBusy(true);
    setError("");
    try {
      const response = await sendContentRequest(
        `/library/${encodeURIComponent(material.id)}/access`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ confirm }),
        },
      );
      const result = (await response.json()) as {
        requiresConfirmation: boolean;
        link?: string;
      };
      if (result.requiresConfirmation) {
        setPendingMaterial(material);
        return;
      }
      if (!result.link) throw new Error("The secure content link was not returned.");
      setPendingMaterial(null);
      const link = new URL(result.link, apiBase()).toString();
      if (material.type === "VIDEO") {
        setActiveVideo({ material, src: link });
      } else {
        window.location.assign(link);
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to access content");
    } finally {
      setBusy(false);
    }
  }

  async function refreshVideoLink(contentItemId: string) {
    const response = await sendContentRequest(
      `/library/${encodeURIComponent(contentItemId)}/access`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      },
    );
    const result = (await response.json()) as {
      requiresConfirmation: boolean;
      link?: string;
    };
    if (result.requiresConfirmation || !result.link) {
      throw new Error("A fresh secure playback link was not returned.");
    }
    return new URL(result.link, apiBase()).toString();
  }

  return (
    <main className="account-page section-shell content-page">
      <section className="account-card content-card">
        <p className="eyebrow">Your learning materials</p>
        <h1>Library</h1>
        <p>Materials are available to the member whose account was activated.</p>
        {!authorized && loading ? <p role="status">Checking session…</p> : null}
        {loading && authorized ? <p role="status">Loading your library…</p> : null}
        {error ? (
          <p className="content-message content-message--error" role="alert">
            {error}
          </p>
        ) : null}
        {!loading && !error && materials.length === 0 ? (
          <p className="content-note">No package materials are available yet.</p>
        ) : null}
        {!loading && !error && materials.length > 0 ? (
          <div className="member-package-grid">
            {materials.map((material) => (
              <article className="member-package-card" key={material.id}>
                <p className="eyebrow">
                  Level {material.packageLevel} · {material.packageName}
                </p>
                <h2>{material.title}</h2>
                <p className="content-note">
                  {material.type === "EBOOK"
                    ? "eBook · watermarked PDF"
                    : "Video · signed playback"}
                </p>
                <button
                  className="button button--secondary"
                  disabled={busy}
                  onClick={() => void requestAccess(material, false)}
                  type="button"
                >
                  {busy
                    ? "Preparing secure link…"
                    : material.type === "EBOOK"
                      ? "Download eBook"
                      : "Play video"}
                </button>
              </article>
            ))}
          </div>
        ) : null}
        {activeVideo ? (
          <section className="library-video-section" aria-label="Video player">
            <p className="eyebrow">Now playing</p>
            <h2>{activeVideo.material.title}</h2>
            <LibraryVideoPlayer
              key={activeVideo.material.id}
              onRefresh={() => refreshVideoLink(activeVideo.material.id)}
              src={activeVideo.src}
            />
          </section>
        ) : null}
        <Link className="button button--secondary" to="/dashboard">
          Back to dashboard
        </Link>
      </section>
      <Dialog
        open={pendingMaterial !== null}
        title="Access ends your refund right"
        onClose={() => setPendingMaterial(null)}
      >
        <p>
          Accessing this Starter material ends its refund right. Continue only if you want to access
          it now.
        </p>
        <div className="assignment-controls">
          <button
            className="button button--primary"
            disabled={busy || pendingMaterial === null}
            onClick={() => {
              if (pendingMaterial) void requestAccess(pendingMaterial, true);
            }}
            type="button"
          >
            {busy ? "Preparing secure link…" : "Continue"}
          </button>
          <button
            className="button button--secondary"
            disabled={busy}
            onClick={() => setPendingMaterial(null)}
            type="button"
          >
            Cancel
          </button>
        </div>
      </Dialog>
    </main>
  );
}

function formatVideoTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.floor(seconds % 60);
  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

function isAppleMobile() {
  return (
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function LibraryVideoPlayer({ src, onRefresh }: { src: string; onRefresh: () => Promise<string> }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const desiredPlaying = useRef(false);
  const pendingResume = useRef<{ time: number; shouldPlay: boolean } | null>(null);
  const refreshedSources = useRef(new Set<string>());
  const [source, setSource] = useState(src);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isAppleMobileDevice, setIsAppleMobileDevice] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [playbackError, setPlaybackError] = useState("");

  useEffect(() => {
    setIsAppleMobileDevice(isAppleMobile());
  }, []);

  useEffect(() => {
    setSource(src);
    setPlaybackError("");
    setCurrentTime(0);
    setDuration(0);
    desiredPlaying.current = false;
    pendingResume.current = null;
    refreshedSources.current.clear();
  }, [src]);

  function onMetadataLoaded() {
    const video = videoRef.current;
    if (!video) return;
    setDuration(Number.isFinite(video.duration) ? video.duration : 0);
    const resume = pendingResume.current;
    if (!resume) return;
    video.currentTime = Math.min(resume.time, video.duration || resume.time);
    setCurrentTime(video.currentTime);
    pendingResume.current = null;
    if (resume.shouldPlay) {
      void video.play().catch(() => {
        desiredPlaying.current = false;
        setPlaybackError("Playback could not resume. Press play to continue.");
      });
    }
  }

  async function togglePlayback() {
    const video = videoRef.current;
    if (!video) return;
    setPlaybackError("");
    if (video.paused || video.ended) {
      try {
        await video.play();
        desiredPlaying.current = true;
      } catch {
        desiredPlaying.current = false;
        setPlaybackError("Playback could not start. Try pressing play again.");
      }
      return;
    }
    desiredPlaying.current = false;
    video.pause();
  }

  function updateVolume(value: number) {
    const video = videoRef.current;
    if (!video) return;
    const nextVolume = Math.max(0, Math.min(1, value));
    video.volume = nextVolume;
    video.muted = nextVolume === 0;
    setVolume(nextVolume);
    setMuted(video.muted);
  }

  function toggleMuted() {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
  }

  async function recoverExpiredPlayback() {
    const video = videoRef.current;
    if (!video || refreshing) return;
    const failedSource = video.currentSrc || source;
    if (refreshedSources.current.has(failedSource)) {
      setPlaybackError("Playback could not be restored. Please try again later.");
      return;
    }
    refreshedSources.current.add(failedSource);
    setRefreshing(true);
    setPlaybackError("");
    try {
      const probe = await fetch(failedSource, { method: "HEAD", credentials: "include" });
      if (probe.status !== 410) {
        throw new Error("The playback link or video is unavailable.");
      }
      pendingResume.current = {
        time: Number.isFinite(video.currentTime) ? video.currentTime : 0,
        shouldPlay: desiredPlaying.current,
      };
      const freshSource = await onRefresh();
      if (freshSource === failedSource) {
        throw new Error("A fresh secure playback link was not issued.");
      }
      setSource(freshSource);
    } catch (error) {
      pendingResume.current = null;
      setPlaybackError(
        error instanceof Error ? error.message : "Unable to refresh the playback link.",
      );
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div
      className="library-video-player"
      onContextMenu={(event) => event.preventDefault()}
      aria-label="Protected video"
    >
      <div className="library-video-stage">
        <video
          ref={videoRef}
          crossOrigin="use-credentials"
          src={source}
          controls={false}
          controlsList="nodownload noplaybackrate nofullscreen noremoteplayback"
          disablePictureInPicture
          disableRemotePlayback
          playsInline
          preload="metadata"
          onContextMenu={(event) => event.preventDefault()}
          onDurationChange={onMetadataLoaded}
          onLoadedMetadata={onMetadataLoaded}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onPlay={() => {
            desiredPlaying.current = true;
            setIsPlaying(true);
          }}
          onPause={() => {
            setIsPlaying(false);
          }}
          onVolumeChange={(event) => {
            setVolume(event.currentTarget.volume);
            setMuted(event.currentTarget.muted);
          }}
          onEnded={() => {
            desiredPlaying.current = false;
            setIsPlaying(false);
          }}
          onError={() => void recoverExpiredPlayback()}
        />
        <span className="library-video-watermark" aria-hidden="true">
          {LIBRARY_VIDEO_WATERMARK}
        </span>
      </div>
      <div className="library-video-controls" aria-label="Video controls">
        <button
          type="button"
          className="library-video-control-button"
          onClick={() => void togglePlayback()}
          aria-label={isPlaying ? "Pause video" : "Play video"}
          aria-pressed={isPlaying}
          disabled={refreshing}
        >
          {isPlaying ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        </button>
        <span className="library-video-time" aria-live="off">
          {formatVideoTime(currentTime)} / {formatVideoTime(duration)}
        </span>
        <input
          className="library-video-seek"
          type="range"
          min={0}
          max={Math.max(duration, 0.1)}
          step={0.1}
          value={Math.min(currentTime, Math.max(duration, 0.1))}
          aria-label="Seek video"
          aria-valuetext={`${formatVideoTime(currentTime)} of ${formatVideoTime(duration)}`}
          disabled={!duration || refreshing}
          onChange={(event) => {
            const nextTime = Number(event.currentTarget.value);
            if (videoRef.current) videoRef.current.currentTime = nextTime;
            setCurrentTime(nextTime);
          }}
        />
        <button
          type="button"
          className="library-video-control-button library-video-mute"
          onClick={toggleMuted}
          aria-label={muted ? "Unmute video" : "Mute video"}
        >
          {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
        </button>
        <input
          className={`library-video-volume${isAppleMobileDevice ? " library-video-volume--hidden" : ""}`}
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          aria-label="Volume"
          disabled={isAppleMobileDevice}
          onChange={(event) => updateVolume(Number(event.currentTarget.value))}
        />
      </div>
      {refreshing ? (
        <p className="content-note" role="status">
          Refreshing secure playback…
        </p>
      ) : null}
      {playbackError ? (
        <p className="content-message content-message--error" role="alert">
          {playbackError}
        </p>
      ) : null}
    </div>
  );
}

export function AdminContentManagementPage() {
  const [packages, setPackages] = useState<AdminPackage[]>([]);
  const [contentItems, setContentItems] = useState<ContentItem[]>([]);
  const [type, setType] = useState<MaterialType>("EBOOK");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [selection, setSelection] = useState<Record<number, string>>({});
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const uploadForm = useRef<HTMLFormElement>(null);
  const navigate = useNavigate();

  async function loadContent() {
    const response = await fetch(`${apiBase()}/admin/content`, { credentials: "include" });
    if (!response.ok) throw new Error(await readError(response));
    const result = (await response.json()) as {
      packages: AdminPackage[];
      contentItems: ContentItem[];
    };
    setPackages(result.packages);
    setContentItems(result.contentItems);
  }

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then(async (session) => {
        if (!active) return;
        if (!session) {
          navigate("/login", { replace: true });
          return;
        }
        if (session.role !== "admin") {
          navigate("/dashboard", { replace: true });
          return;
        }
        setAuthorized(true);
        await loadContent();
      })
      .catch((requestError: unknown) => {
        if (active)
          setError(requestError instanceof Error ? requestError.message : "Unable to load content");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [navigate]);

  const unassignedItems = useMemo(
    () => contentItems.filter((item) => item.assignedPackage === null),
    [contentItems],
  );

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setError("Choose a file to upload.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const body = new FormData();
      body.set("type", type);
      body.set("title", title);
      body.set("file", file);
      await sendContentRequest("/admin/content/upload", { method: "POST", body });
      setTitle("");
      setFile(null);
      uploadForm.current?.reset();
      await loadContent();
      setMessage("Content uploaded privately. Assign it to a package below.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  async function assign(item: AdminPackage, contentItemId: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await sendContentRequest(
        `/admin/content/${encodeURIComponent(contentItemId)}/packages/${item.level}`,
        { method: "POST" },
      );
      await loadContent();
      setSelection((current) => ({ ...current, [item.level]: "" }));
      setMessage(`Material assigned to ${item.name}.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Assignment failed");
    } finally {
      setBusy(false);
    }
  }

  async function unassign(item: AdminPackage, contentItemId: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await sendContentRequest(
        `/admin/content/${encodeURIComponent(contentItemId)}/packages/${item.level}`,
        { method: "DELETE" },
      );
      await loadContent();
      setMessage(`Material removed from ${item.name}.`);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not remove assignment",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="account-page section-shell content-page">
      <section className="account-card content-card">
        <p className="eyebrow">Admin</p>
        <h1>Content management</h1>
        <p>Upload private eBooks or protected videos, then assign each material to one package.</p>
        {loading ? <p role="status">Checking session and loading content…</p> : null}
        {authorized ? (
          <>
            <form className="content-upload-form" onSubmit={upload} ref={uploadForm}>
              <label className="form-field">
                <span className="form-field__label">Content type</span>
                <select
                  className="form-control"
                  value={type}
                  onChange={(event) => {
                    setType(event.target.value as MaterialType);
                    setFile(null);
                  }}
                >
                  <option value="EBOOK">eBook (PDF, up to 20 MB)</option>
                  <option value="VIDEO">Video (MP4 or WebM, up to 500 MB)</option>
                </select>
              </label>
              <label className="form-field">
                <span className="form-field__label">Title</span>
                <input
                  className="form-control"
                  maxLength={200}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="e.g. Trading fundamentals"
                  required
                  value={title}
                />
              </label>
              <label className="form-field">
                <span className="form-field__label">File</span>
                <input
                  accept={
                    type === "EBOOK" ? "application/pdf,.pdf" : "video/mp4,video/webm,.mp4,.webm"
                  }
                  className="form-control"
                  onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                  required
                  type="file"
                />
              </label>
              <button className="button button--primary" disabled={busy} type="submit">
                {busy ? "Uploading…" : "Upload content"}
              </button>
            </form>
            <AdminAlert error={error} success={message} />
            <div className="admin-package-grid">
              {packages.map((item) => {
                const assignedEbooks = item.materials.filter(
                  (material) => material.type === "EBOOK",
                ).length;
                const ebookRoom = assignedEbooks < ebookLimits[item.level];
                const available = unassignedItems.filter((content) =>
                  content.type === "VIDEO" ? item.level >= 3 : ebookRoom,
                );
                return (
                  <article className="member-package-card" key={item.id}>
                    <div className="content-row">
                      <div>
                        <p className="eyebrow">Level {item.level}</p>
                        <h2>{item.name}</h2>
                      </div>
                      <span className="package-status">
                        {assignedEbooks}/{ebookLimits[item.level]} eBooks
                      </span>
                    </div>
                    <ul className="admin-material-list">
                      {item.materials.map((material) => (
                        <li key={material.id}>
                          <span>
                            {material.type === "EBOOK" ? "eBook" : "Video"} · {material.title}
                          </span>
                          <button
                            className="button button--ghost"
                            disabled={busy}
                            onClick={() => void unassign(item, material.id)}
                            type="button"
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                    {available.length > 0 ? (
                      <div className="assignment-controls">
                        <select
                          aria-label={`Material to assign to ${item.name}`}
                          className="form-control"
                          onChange={(event) =>
                            setSelection((current) => ({
                              ...current,
                              [item.level]: event.target.value,
                            }))
                          }
                          value={selection[item.level] ?? ""}
                        >
                          <option value="">Select unassigned material</option>
                          {available.map((content) => (
                            <option key={content.id} value={content.id}>
                              {content.type === "EBOOK" ? "eBook" : "Video"} · {content.title}
                            </option>
                          ))}
                        </select>
                        <button
                          className="button button--secondary"
                          disabled={busy || !selection[item.level]}
                          onClick={() => void assign(item, selection[item.level] ?? "")}
                          type="button"
                        >
                          Assign material
                        </button>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
            <Link className="button button--secondary" to="/admin">
              Back to admin
            </Link>
          </>
        ) : null}
      </section>
    </main>
  );
}
