-- HQ: the owner's private planning records (master's applications, career search),
-- imported from planning-chat exports and edited in the admin dashboard under /admin/hq.
-- Never read by a public page. One shared table for every kind of record; the per-type
-- extras a later feature needs go in `meta` rather than a table of their own.

CREATE TABLE hq_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('masters', 'career', 'manual')),
  ext_id TEXT NOT NULL,                    -- the export's own id; 'manual-<n>' for items added here
  type TEXT NOT NULL CHECK (type IN (
    'application', 'program', 'scholarship', 'deadline', 'task', 'document',
    'exam', 'contact', 'note', 'target', 'goal', 'project', 'skill')),
  title TEXT NOT NULL,
  organization TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN (
    'idea', 'researching', 'in_progress', 'submitted', 'test', 'interview',
    'offer', 'accepted', 'rejected', 'done', 'dropped')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
  -- The export's four dates, as YYYY-MM-DD, or NULL.
  deadline TEXT CHECK (deadline IS NULL OR deadline GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  submitted TEXT CHECK (submitted IS NULL OR submitted GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  decision TEXT CHECK (decision IS NULL OR decision GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  event TEXT CHECK (event IS NULL OR event GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  details TEXT NOT NULL DEFAULT '',
  next_action TEXT NOT NULL DEFAULT '',
  links TEXT NOT NULL DEFAULT '[]',        -- JSON array of URLs
  source_chat TEXT NOT NULL DEFAULT '',
  unconfirmed INTEGER NOT NULL DEFAULT 0 CHECK (unconfirmed IN (0, 1)),
  meta TEXT NOT NULL DEFAULT '{}',         -- JSON object for per-type extras
  imported_at TEXT,                        -- last time an import wrote this row
  edited_at TEXT,                          -- last time it was edited in the dashboard
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source, ext_id)
);

CREATE INDEX hq_items_by_deadline ON hq_items (deadline);
CREATE INDEX hq_items_by_status ON hq_items (status);
CREATE INDEX hq_items_by_type ON hq_items (type);
CREATE INDEX hq_items_by_source ON hq_items (source);

-- related_ids, resolved to rows. Directional as exported; pages show both directions.
CREATE TABLE hq_links (
  from_item INTEGER NOT NULL REFERENCES hq_items (id) ON DELETE CASCADE,
  to_item INTEGER NOT NULL REFERENCES hq_items (id) ON DELETE CASCADE,
  PRIMARY KEY (from_item, to_item)
);

CREATE INDEX hq_links_to ON hq_links (to_item);
