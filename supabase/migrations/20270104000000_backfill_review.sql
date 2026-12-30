-- Marking backfilled transactions reviewed in one go.
--
-- A synced history lands unreviewed, so once it has all been read To review
-- offers to mark it reviewed: everything, or the payments made in a range of
-- days. A transaction is backfilled when Nest first saw it more than 48 hours
-- after it was made, the same line that keeps it out of review notifications
-- (`isReviewable`). Each member answers for themselves, and is asked again only
-- about what lands after their answer.

alter table public.accounts
  add column ledger_caught_up boolean not null default false;
comment on column public.accounts.ledger_caught_up is 'Whether up-sync has read this account''s history up to the present; false until its first pass finishes, and while a later pass still has older windows to read. Written only by up-sync.';

alter table public.members
  add column backfill_review_answered_at timestamptz;
comment on column public.members.backfill_review_answered_at is 'When this member last answered the offer to mark backfilled transactions reviewed; the offer covers only transactions first seen since. Written only by answer_backfill_review.';

-- ── What the offer covers ────────────────────────────────────────────────────

-- Runs as its owner and re-applies review_transaction's visibility predicate.
create function public.backfilled_transactions_to_review()
returns table (transaction_id uuid, member_id uuid, posted_on date)
language sql
security definer
set search_path = ''
stable
as $$
  select t.id, m.id, (t.posted_at at time zone h.timezone)::date
  from public.members m
  join public.households h on h.id = m.household_id
  join public.transactions t on t.household_id = m.household_id
  where m.user_id = (select auth.uid())
    and t.source = 'up'
    and t.is_categorizable
    and t.reviewed_at is null
    and t.category_flagged_wrong_at is null
    and t.posted_at < t.created_at - interval '48 hours'
    and (m.backfill_review_answered_at is null or t.created_at > m.backfill_review_answered_at)
    and t.account_id in (select public.visible_balance_account_ids())
    and t.id not in (select public.hidden_gift_transaction_ids_for_current_member())
    and not exists (
      select 1
      from public.accounts a
      where a.household_id = m.household_id
        and a.source = 'up'
        and a.deleted_from_source_at is null
        and a.id in (select public.visible_balance_account_ids())
        and (a.ledger_resync_pending or not a.ledger_caught_up)
        and exists (
          select 1 from public.members c
          where c.household_id = a.household_id
            and c.up_connected_at is not null
            and (a.owner_member_id is null or a.owner_member_id = c.id)
        )
    );
$$;
comment on function public.backfilled_transactions_to_review() is 'The backfilled transactions the caller is offered to mark reviewed, each with their member and its local payment date: unreviewed, categorisable Up transactions the caller can see, first seen over 48 hours after they were made and since the caller''s last answer, and not flagged with the wrong category. Empty while any connected account the caller can see still has history to read.';

revoke execute on function public.backfilled_transactions_to_review() from public, anon, authenticated;

create function public.backfill_review_offer(p_from date default null, p_to date default null)
returns table (transactions integer, first_on date, last_on date)
language sql
security definer
set search_path = ''
stable
as $$
  select count(*)::integer, min(b.posted_on), max(b.posted_on)
  from public.backfilled_transactions_to_review() b
  where (p_from is null or b.posted_on >= p_from)
    and (p_to is null or b.posted_on <= p_to);
$$;
comment on function public.backfill_review_offer(date, date) is 'How many backfilled transactions the caller can mark reviewed, and the first and last day they were made, within p_from..p_to (inclusive, in the household''s timezone; null leaves that end open). Always one row; a count of 0 means there is nothing to offer.';

revoke execute on function public.backfill_review_offer(date, date) from public, anon;
grant execute on function public.backfill_review_offer(date, date) to authenticated;

-- ── Answering it ─────────────────────────────────────────────────────────────

create function public.answer_backfill_review(
  p_mark_reviewed boolean,
  p_from date default null,
  p_to date default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_marked integer := 0;
begin
  if p_mark_reviewed then
    update public.transactions t
      set reviewed_at = now(), reviewed_by_member_id = b.member_id
      from public.backfilled_transactions_to_review() b
      where t.id = b.transaction_id
        and t.reviewed_at is null
        and (p_from is null or b.posted_on >= p_from)
        and (p_to is null or b.posted_on <= p_to);
    get diagnostics v_marked = row_count;
  end if;

  update public.members
    set backfill_review_answered_at = now()
    where user_id = (select auth.uid());

  return v_marked;
end;
$$;
comment on function public.answer_backfill_review(boolean, date, date) is 'Answers the caller''s backfill review offer. p_mark_reviewed true marks the offered transactions made in p_from..p_to (as backfill_review_offer reads them) reviewed by the caller''s member, keeping their notes; false marks none. Either way the offer closes, the rest staying to review. Returns how many it marked.';

revoke execute on function public.answer_backfill_review(boolean, date, date) from public, anon;
grant execute on function public.answer_backfill_review(boolean, date, date) to authenticated;
