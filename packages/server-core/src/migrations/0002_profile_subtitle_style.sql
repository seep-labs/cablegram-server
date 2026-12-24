-- How a profile's subtitles look on every TV (size, color, background, edge, bold). NULL means the defaults.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS subtitle_style JSONB;
