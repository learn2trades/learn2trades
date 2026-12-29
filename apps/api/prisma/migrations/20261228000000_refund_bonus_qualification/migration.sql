ALTER TABLE `ledger_entries`
  ADD COLUMN `qualified_by_order_id` VARCHAR(30) NULL,
  ADD INDEX `ledger_entries_beneficiary_id_qualified_by_order_id_status_idx`
    (`beneficiary_id`, `qualified_by_order_id`, `status`),
  ADD CONSTRAINT `ledger_entries_qualified_by_order_id_fkey`
    FOREIGN KEY (`qualified_by_order_id`) REFERENCES `orders` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

UPDATE `ledger_entries` AS bonus
SET `qualified_by_order_id` = (
  SELECT qualification_order.`id`
  FROM `orders` AS qualification_order
  INNER JOIN `packages` AS qualification_package
    ON qualification_package.`id` = qualification_order.`package_id`
  WHERE qualification_order.`user_id` = bonus.`beneficiary_id`
    AND qualification_order.`status` = 'paid'
    AND qualification_order.`activated_at` IS NOT NULL
    AND qualification_order.`activated_at` <= bonus.`created_at`
    AND qualification_package.`level` = CASE bonus.`type`
      WHEN 'STARTER' THEN 1
      WHEN 'INTERN' THEN 2
      WHEN 'EXPLORER' THEN 3
      WHEN 'MASTERY' THEN 4
    END
  ORDER BY qualification_order.`activated_at` DESC, qualification_order.`id` DESC
  LIMIT 1
)
WHERE bonus.`status` IN ('pending', 'available')
  AND bonus.`type` IN ('STARTER', 'INTERN', 'EXPLORER', 'MASTERY');
