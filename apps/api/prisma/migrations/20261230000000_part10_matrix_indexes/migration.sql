CREATE INDEX `orders_status_activated_at_id_idx`
    ON `orders` (`status`, `activated_at`, `id`);
