ALTER TABLE `packages`
  ADD COLUMN `refund_fee_paise` INTEGER UNSIGNED NOT NULL DEFAULT 0;

UPDATE `packages`
SET `refund_fee_paise` = CASE `level`
  WHEN 1 THEN 9900
  WHEN 2 THEN 19900
  WHEN 3 THEN 49900
  WHEN 4 THEN 99900
  ELSE 0
END;

ALTER TABLE `orders`
  ADD COLUMN `refund_fee_paise` INTEGER UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN `refund_hold_until` DATETIME(3) NULL;

UPDATE `orders` AS activation
INNER JOIN `packages` AS package ON package.`id` = activation.`package_id`
SET activation.`refund_fee_paise` = package.`refund_fee_paise`;

ALTER TABLE `refunds`
  DROP INDEX `refunds_order_id_key`,
  ADD COLUMN `open_user_id` VARCHAR(30) NULL,
  ADD COLUMN `fee_paise` INTEGER UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN `decline_reason` VARCHAR(500) NULL,
  ADD COLUMN `declined_at` DATETIME(3) NULL,
  ADD COLUMN `resolved_at` DATETIME(3) NULL,
  ADD UNIQUE INDEX `refunds_open_user_id_key` (`open_user_id`),
  ADD INDEX `refunds_order_id_status_idx` (`order_id`, `status`),
  ADD CONSTRAINT `refunds_open_user_id_fkey`
    FOREIGN KEY (`open_user_id`) REFERENCES `users` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `credit_notes`
  ADD COLUMN `fee_paise` INTEGER UNSIGNED NOT NULL DEFAULT 0;
