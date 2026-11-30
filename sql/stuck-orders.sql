-- Orders that have been "charging" for more than 2 minutes.
-- Run this on a schedule and alert when it returns rows.
select id, status, updated_at, now() - updated_at as stuck_for
from orders
where status = 'charging'
  and updated_at < now() - interval '2 minutes'
order by updated_at;

-- Orders saved but never published to the queue (outbox rows waiting too long).
select order_id, created_at, now() - created_at as waiting_for
from outbox
where sent_at is null
  and created_at < now() - interval '1 minute'
order by created_at;

-- Orders that will miss their deadline soon and are still not paid.
select id, status, deliver_by, deliver_by - now() as time_left
from orders
where status in ('received', 'charging')
  and deliver_by is not null
  and deliver_by < now() + interval '15 minutes'
order by deliver_by;
