-- 004: Append-only audit log. UPDATE and DELETE on audit_logs are rejected by the database.
-- With binary logging on, MySQL needs log_bin_trust_function_creators=1 (set in docker-compose
-- and CI) or the SUPER/SYSTEM_VARIABLES_ADMIN privilege to create triggers.

CREATE TRIGGER trg_audit_logs_no_update BEFORE UPDATE ON audit_logs
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only';

CREATE TRIGGER trg_audit_logs_no_delete BEFORE DELETE ON audit_logs
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only';
