-- [REMOTE-LOGOUT] coluna para invalidar tokens JWT (logout remoto pelo admin)
ALTER TABLE `users` ADD COLUMN `token_version` INT NOT NULL DEFAULT 0;
