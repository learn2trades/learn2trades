CREATE TRIGGER `wallet_transactions_immutable_update`
BEFORE UPDATE ON `wallet_transactions`
FOR EACH ROW
SIGNAL SQLSTATE '45000'
  SET MESSAGE_TEXT = 'Wallet transactions cannot be changed';

CREATE TRIGGER `wallet_transactions_immutable_delete`
BEFORE DELETE ON `wallet_transactions`
FOR EACH ROW
SIGNAL SQLSTATE '45000'
  SET MESSAGE_TEXT = 'Wallet transactions cannot be deleted';
