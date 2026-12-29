CREATE TABLE `company_payment_qrs` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `image_key` VARCHAR(191) NOT NULL,
  `content_type` VARCHAR(32) NOT NULL,
  `payee_name` VARCHAR(160) NOT NULL,
  `upi_id` VARCHAR(255) NOT NULL,
  `changed_by_admin_id` VARCHAR(30) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `company_payment_qrs_image_key_key` (`image_key`),
  INDEX `company_payment_qrs_changed_by_admin_id_created_at_idx` (`changed_by_admin_id`, `created_at`),
  CONSTRAINT `company_payment_qrs_changed_by_admin_id_fkey`
    FOREIGN KEY (`changed_by_admin_id`) REFERENCES `admins` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
