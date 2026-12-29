ALTER TABLE `orders`
  ADD COLUMN `payer_id` VARCHAR(30) NULL,
  ADD COLUMN `activation_key` VARCHAR(191) NULL,
  ADD COLUMN `activated_at` DATETIME(3) NULL,
  ADD COLUMN `refund_eligible_until` DATETIME(3) NULL,
  ADD COLUMN `refund_closed_at` DATETIME(3) NULL,
  ADD UNIQUE INDEX `orders_activation_key_key` (`activation_key`),
  ADD INDEX `orders_payer_id_created_at_idx` (`payer_id`, `created_at`),
  ADD CONSTRAINT `orders_payer_id_fkey`
    FOREIGN KEY (`payer_id`) REFERENCES `users` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE `wallets` (
  `id` VARCHAR(30) NOT NULL,
  `user_id` VARCHAR(30) NOT NULL,
  `type` ENUM('main', 'withdraw') NOT NULL,
  `balance_paise` INT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  UNIQUE INDEX `wallets_user_id_type_key` (`user_id`, `type`),
  PRIMARY KEY (`id`),
  CONSTRAINT `wallets_user_id_fkey`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `wallet_transactions` (
  `id` VARCHAR(30) NOT NULL,
  `wallet_id` VARCHAR(30) NOT NULL,
  `direction` ENUM('credit', 'debit') NOT NULL,
  `amount_paise` INT UNSIGNED NOT NULL,
  `type` VARCHAR(40) NOT NULL,
  `reference_type` VARCHAR(40) NOT NULL,
  `reference_id` VARCHAR(30) NOT NULL,
  `idempotency_key` VARCHAR(191) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `wallet_transactions_idempotency_key_key` (`idempotency_key`),
  INDEX `wallet_transactions_wallet_id_created_at_idx` (`wallet_id`, `created_at`),
  INDEX `wallet_transactions_reference_type_reference_id_idx` (`reference_type`, `reference_id`),
  PRIMARY KEY (`id`),
  CONSTRAINT `wallet_transactions_wallet_id_fkey`
    FOREIGN KEY (`wallet_id`) REFERENCES `wallets` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `qr_top_ups` (
  `id` VARCHAR(30) NOT NULL,
  `user_id` VARCHAR(30) NOT NULL,
  `amount_paise` INT UNSIGNED NOT NULL,
  `utr` VARCHAR(80) NOT NULL,
  `screenshot_key` VARCHAR(191) NOT NULL,
  `status` ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  `rejection_reason` VARCHAR(500) NULL,
  `reviewed_by_admin_id` VARCHAR(30) NULL,
  `reviewed_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL,
  UNIQUE INDEX `qr_top_ups_utr_key` (`utr`),
  UNIQUE INDEX `qr_top_ups_screenshot_key_key` (`screenshot_key`),
  INDEX `qr_top_ups_user_id_created_at_idx` (`user_id`, `created_at`),
  INDEX `qr_top_ups_status_created_at_idx` (`status`, `created_at`),
  PRIMARY KEY (`id`),
  CONSTRAINT `qr_top_ups_user_id_fkey`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `qr_top_ups_reviewed_by_admin_id_fkey`
    FOREIGN KEY (`reviewed_by_admin_id`) REFERENCES `admins` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `withdrawal_requests`
  ADD COLUMN `idempotency_key` VARCHAR(191) NULL,
  ADD UNIQUE INDEX `withdrawal_requests_idempotency_key_key` (`idempotency_key`);
