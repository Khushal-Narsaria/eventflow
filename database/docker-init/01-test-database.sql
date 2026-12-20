-- Separate database for integration tests (real MySQL, never the dev data).
CREATE DATABASE IF NOT EXISTS eventflow_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
GRANT ALL PRIVILEGES ON eventflow_test.* TO 'eventflow'@'%';
FLUSH PRIVILEGES;
