-- A content item belongs to exactly one package, keeping package materials separate.
ALTER TABLE `package_content`
  ADD UNIQUE INDEX `package_content_content_item_id_key` (`content_item_id`);
