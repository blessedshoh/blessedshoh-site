-- HQ phase 2: what HQ adds on top of the imported items. Each table is keyed on
-- hq_items.id and is written only from HQ (pages, update blocks, the connector), never by
-- a full import, so re-importing an export cannot wipe any of it.

-- One cell of the document checklist: a document item x an application/program item.
CREATE TABLE hq_requirements (
  doc_id INTEGER NOT NULL REFERENCES hq_items (id) ON DELETE CASCADE,
  app_id INTEGER NOT NULL REFERENCES hq_items (id) ON DELETE CASCADE,
  requirement TEXT NOT NULL DEFAULT 'required' CHECK (requirement IN ('required', 'optional', 'not_needed')),
  status TEXT NOT NULL DEFAULT 'missing' CHECK (status IN ('missing', 'drafting', 'ready', 'uploaded')),
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (doc_id, app_id)
);
CREATE INDEX hq_requirements_by_app ON hq_requirements (app_id);

-- One recommendation letter: a referee (a contact item) x an application/program item.
CREATE TABLE hq_letters (
  referee_id INTEGER NOT NULL REFERENCES hq_items (id) ON DELETE CASCADE,
  app_id INTEGER NOT NULL REFERENCES hq_items (id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'to_ask' CHECK (status IN ('to_ask', 'requested', 'agreed', 'submitted', 'declined')),
  due TEXT CHECK (due IS NULL OR due GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),   -- NULL: the program's deadline
  requested_on TEXT CHECK (requested_on IS NULL OR requested_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  reminded_on TEXT CHECK (reminded_on IS NULL OR reminded_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  submitted_on TEXT CHECK (submitted_on IS NULL OR submitted_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (referee_id, app_id)
);
CREATE INDEX hq_letters_by_app ON hq_letters (app_id);

-- Networking state for a contact item.
CREATE TABLE hq_contacts (
  item_id INTEGER PRIMARY KEY REFERENCES hq_items (id) ON DELETE CASCADE,
  stage TEXT NOT NULL DEFAULT 'to_contact' CHECK (stage IN (
    'to_contact', 'sent', 'replied', 'chat_booked', 'chat_done', 'referral', 'no_reply', 'bounced')),
  is_referee INTEGER NOT NULL DEFAULT 0 CHECK (is_referee IN (0, 1)),
  email TEXT NOT NULL DEFAULT '',
  linkedin TEXT NOT NULL DEFAULT '',
  connection TEXT NOT NULL DEFAULT '',
  follow_up TEXT CHECK (follow_up IS NULL OR follow_up GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  follow_ups_sent INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The contact log.
CREATE TABLE hq_touches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES hq_items (id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  channel TEXT NOT NULL CHECK (channel IN ('email', 'linkedin', 'call', 'chat', 'other')),
  direction TEXT NOT NULL CHECK (direction IN ('out', 'in')),
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX hq_touches_by_item ON hq_touches (item_id, day);

-- Application limits and rules per firm, matched to applications by organization name.
CREATE TABLE hq_firms (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  app_limit INTEGER CHECK (app_limit IS NULL OR app_limit >= 0),
  used_outside INTEGER NOT NULL DEFAULT 0 CHECK (used_outside >= 0),
  sponsorship TEXT NOT NULL DEFAULT 'unknown' CHECK (sponsorship IN ('yes', 'no', 'unknown')),
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per daily email sent, so a retried cron run never sends twice.
CREATE TABLE hq_digests (
  day TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL DEFAULT (datetime('now')),
  entries INTEGER NOT NULL DEFAULT 0
);

-- Every existing contact starts with a stage taken from its imported status. Imported
-- contacts kept their follow-up date in `deadline` while an email was awaiting a reply.
INSERT INTO hq_contacts (item_id, stage, follow_up)
SELECT id,
  CASE status
    WHEN 'submitted' THEN 'sent'
    WHEN 'in_progress' THEN 'replied'
    WHEN 'interview' THEN 'chat_booked'
    WHEN 'test' THEN 'chat_booked'
    WHEN 'offer' THEN 'referral'
    WHEN 'accepted' THEN 'referral'
    WHEN 'done' THEN 'chat_done'
    WHEN 'rejected' THEN 'no_reply'
    WHEN 'dropped' THEN 'no_reply'
    ELSE 'to_contact'
  END,
  CASE WHEN status = 'submitted' THEN deadline END
FROM hq_items WHERE type = 'contact';
