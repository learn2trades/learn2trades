ALTER TABLE `refunds`
  DROP INDEX `refunds_order_id_idx`,
  MODIFY `payment_id` VARCHAR(30) NULL,
  ADD COLUMN `idempotency_key` VARCHAR(191) NULL,
  ADD COLUMN `payer_notified_at` DATETIME(3) NULL,
  ADD UNIQUE INDEX `refunds_order_id_key` (`order_id`),
  ADD UNIQUE INDEX `refunds_idempotency_key_key` (`idempotency_key`);

CREATE TABLE `credit_notes` (
  `id` VARCHAR(30) NOT NULL,
  `refund_id` VARCHAR(30) NOT NULL,
  `order_id` VARCHAR(30) NOT NULL,
  `recipient_user_id` VARCHAR(30) NOT NULL,
  `credit_note_no` VARCHAR(80) NOT NULL,
  `invoice_no` VARCHAR(80) NULL,
  `recipient_name` VARCHAR(160) NOT NULL,
  `amount_paise` INTEGER UNSIGNED NOT NULL,
  `gst_rate` DECIMAL(5, 2) NOT NULL,
  `issued_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `credit_notes_refund_id_key` (`refund_id`),
  UNIQUE INDEX `credit_notes_credit_note_no_key` (`credit_note_no`),
  INDEX `credit_notes_order_id_idx` (`order_id`),
  INDEX `credit_notes_recipient_user_id_issued_at_idx` (`recipient_user_id`, `issued_at`),
  PRIMARY KEY (`id`),
  CONSTRAINT `credit_notes_refund_id_fkey`
    FOREIGN KEY (`refund_id`) REFERENCES `refunds` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `credit_notes_order_id_fkey`
    FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `credit_notes_recipient_user_id_fkey`
    FOREIGN KEY (`recipient_user_id`) REFERENCES `users` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
