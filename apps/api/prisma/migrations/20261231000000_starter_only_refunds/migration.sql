UPDATE `packages`
SET `refund_fee_paise` = 0
WHERE `level` IN (2, 3, 4);
