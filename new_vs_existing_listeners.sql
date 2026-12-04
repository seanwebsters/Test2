-- New vs existing listeners for each sleep story released 27 Apr - 25 Oct 2026.
-- Run in Databricks. Same table and filters as the Sleep_Story_Usage_3.xlsx queries.
--
-- Listeners are counted from the story's launch week through 25 Oct 2026, and each one
-- is put in one group, based on the week they first played the story:
--   new_to_calm   : their first-ever Calm session (any content) was in that same week
--   new_to_sleep  : they had used Calm before, but their first-ever sleep story was in that week
--   existing      : they had already listened to sleep stories before that week
-- "First-ever" means the earliest session in sessions_all. If the table doesn't hold an
-- account's full history, older accounts can show up as new; an account creation date
-- would be a better source if you have one.

WITH releases (guide_title, launch_week) AS (
  VALUES
    ('History of Animal Sleeping Behaviors',            DATE '2026-04-27'),
    ('A School in the Mountains',                       DATE '2026-05-25'),
    ('Terms of Service',                                DATE '2026-06-01'),
    ('The Solar Eclipse of 1925',                       DATE '2026-06-22'),
    ('An Evening Aboard Pan Am 707 to Paris',           DATE '2026-06-22'),
    ('Tranquil Trails of Maine',                        DATE '2026-07-06'),
    ('Runway Beneath the Northern Lights',              DATE '2026-07-13'),
    ('The Three Musketeers',                            DATE '2026-07-27'),
    ('Humphrey in Ireland',                             DATE '2026-08-10'),
    ('Mysteries in The Marigny: The Portrait',          DATE '2026-08-24'),
    ('Humphrey in Thailand',                            DATE '2026-08-24'),
    ('The Tavernmaid and the Groom: A Wyntermere Tale', DATE '2026-09-07'),
    ('Late Night Laps',                                 DATE '2026-09-14'),
    ('The Minor Mysteries: The Violin at Sunset',       DATE '2026-10-12')
),
sess AS (
  SELECT acnt_id, guide_title, session_type, CAST(date_trunc('week', logged_at) AS DATE) AS wk
  FROM data_prod_calm_dtc_silver.core.sessions_all
  WHERE logged_at < '2026-10-26'
    AND record_type IN ('completed_session', 'uncompleted_session')
),
first_any AS (      -- first week each account used Calm at all
  SELECT acnt_id, MIN(wk) AS first_calm_wk FROM sess GROUP BY 1
),
first_sleep AS (    -- first week each account played any sleep story
  SELECT acnt_id, MIN(wk) AS first_sleep_wk FROM sess WHERE session_type = 'sleep' GROUP BY 1
),
story_listeners AS (  -- first week each account played each new release, on or after launch
  SELECT s.guide_title, r.launch_week, s.acnt_id, MIN(s.wk) AS first_story_wk
  FROM sess s JOIN releases r USING (guide_title)
  WHERE s.session_type = 'sleep' AND s.wk >= r.launch_week
  GROUP BY 1, 2, 3
),
labelled AS (
  SELECT l.*,
    CASE WHEN a.first_calm_wk  >= l.first_story_wk THEN 'new_to_calm'
         WHEN f.first_sleep_wk >= l.first_story_wk THEN 'new_to_sleep'
         ELSE 'existing' END AS listener_type
  FROM story_listeners l
  JOIN first_any a USING (acnt_id)
  JOIN first_sleep f USING (acnt_id)
)
SELECT guide_title AS title, launch_week,
  COUNT(*)                                                         AS listeners,
  SUM(CASE WHEN listener_type = 'new_to_calm'  THEN 1 ELSE 0 END)  AS new_to_calm,
  SUM(CASE WHEN listener_type = 'new_to_sleep' THEN 1 ELSE 0 END)  AS new_to_sleep_stories,
  SUM(CASE WHEN listener_type = 'existing'     THEN 1 ELSE 0 END)  AS existing,
  ROUND(AVG(CASE WHEN listener_type = 'new_to_calm' THEN 1.0 ELSE 0 END), 4) AS share_new_to_calm,
  -- the same split for launch week only
  SUM(CASE WHEN first_story_wk = launch_week THEN 1 ELSE 0 END)                                       AS launch_week_listeners,
  SUM(CASE WHEN first_story_wk = launch_week AND listener_type = 'new_to_calm'  THEN 1 ELSE 0 END)    AS launch_week_new_to_calm,
  SUM(CASE WHEN first_story_wk = launch_week AND listener_type = 'new_to_sleep' THEN 1 ELSE 0 END)    AS launch_week_new_to_sleep
FROM labelled
GROUP BY 1, 2
ORDER BY launch_week, title;
