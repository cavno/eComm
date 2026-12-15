-- SP-API S5：Amazon Ads API。广告账户（profile）挂在授权店铺上；Ads API 的 LWA 应用凭据取环境变量 ADS_CLIENT_ID / ADS_CLIENT_SECRET，
-- 广告授权的 refresh token 同样只记环境变量名。
ALTER TABLE platform_connector.accounts
  ADD COLUMN ads_profile_id text CHECK (ads_profile_id ~ '^[0-9]{1,20}$'),
  ADD COLUMN ads_refresh_token_env text CHECK (ads_refresh_token_env ~ '^[A-Z][A-Z0-9_]*$');
