-- Prevent reuse of an admin TOTP code within the same 30-second counter window.
ALTER TABLE `admins`
  ADD COLUMN `totp_last_counter` INTEGER UNSIGNED NULL;
