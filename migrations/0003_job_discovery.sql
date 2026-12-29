-- One-time codes from signed agent requests, kept until the signature expires.
CREATE TABLE agent_requests (
    once TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Public job boards checked in December 2026.
INSERT INTO job_sources (kind, name, config_json) VALUES
    ('greenhouse', 'Databricks', '{"board":"databricks"}'),
    ('greenhouse', 'Druva', '{"board":"druva"}'),
    ('greenhouse', 'Groww', '{"board":"groww"}'),
    ('greenhouse', 'Rubrik', '{"board":"rubrik"}'),
    ('greenhouse', 'Stripe', '{"board":"stripe"}'),
    ('lever', 'CRED', '{"board":"cred"}'),
    ('lever', 'FamPay', '{"board":"fampay"}'),
    ('lever', 'Meesho', '{"board":"meesho"}'),
    ('lever', 'Paytm', '{"board":"paytm"}'),
    ('lever', 'Zeta', '{"board":"zeta"}'),
    ('ashby', 'Atlan', '{"board":"atlan"}'),
    ('ashby', 'OpenAI', '{"board":"openai"}'),
    ('ashby', 'Sarvam AI', '{"board":"sarvam"}');
