ALTER TABLE `ledger_entries`
  ADD COLUMN `gross_paise` INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN `fee_paise` INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN `net_paise` INT UNSIGNED NOT NULL DEFAULT 0;

UPDATE `ledger_entries`
SET `gross_paise` = `amount_paise`,
    `net_paise` = `amount_paise`
WHERE `gross_paise` = 0;

ALTER TABLE `withdrawal_requests`
  ADD COLUMN `deduction_paise` INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN `adjust_paise` INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN `net_paise` INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN `adjust_remarks` VARCHAR(500) NULL,
  ADD COLUMN `holder_name` VARCHAR(160) NULL,
  ADD COLUMN `bank_name` VARCHAR(160) NULL,
  ADD COLUMN `account_number` VARCHAR(18) NULL,
  ADD COLUMN `ifsc` VARCHAR(11) NULL,
  ADD COLUMN `upi_number` VARCHAR(16) NULL,
  ADD COLUMN `upi_id` VARCHAR(255) NULL,
  ADD COLUMN `payment_mode` VARCHAR(16) NULL,
  ADD COLUMN `screenshot_key` VARCHAR(191) NULL,
  ADD COLUMN `accepted_at` DATETIME(3) NULL,
  ADD COLUMN `declined_at` DATETIME(3) NULL,
  ADD COLUMN `remarks` VARCHAR(500) NULL,
  ADD COLUMN `reviewed_by_admin_id` VARCHAR(30) NULL;

CREATE UNIQUE INDEX `withdrawal_requests_screenshot_key_key`
  ON `withdrawal_requests` (`screenshot_key`);

ALTER TABLE `company_payment_qrs`
  ADD COLUMN `bank_name` VARCHAR(160) NOT NULL DEFAULT '',
  ADD COLUMN `bank_account_number` VARCHAR(18) NOT NULL DEFAULT '',
  ADD COLUMN `bank_ifsc` VARCHAR(11) NOT NULL DEFAULT '';
