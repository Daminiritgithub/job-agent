-- Copy to private/preferences.sql and enter your own values.
-- tracks: most wanted first. exclusions: words or companies to skip. weights: how much each part counts.
INSERT OR REPLACE INTO career_preferences
    (id, tracks_json, locations_json, exclusions_json, weights_json, ctc_min_lpa, ctc_max_lpa, notice_days)
VALUES (1,
    '["Applied AI Engineer","Data Engineer"]',
    '["Bengaluru","Pune"]',
    '[]',
    '{"skills":35,"experience":20,"responsibilities":15,"projects":10,"location":8,"education":5,"ctc":4,"notice":3}',
    5, 7, 30);
