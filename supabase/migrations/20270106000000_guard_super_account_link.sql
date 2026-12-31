-- Who may link an account as super. A linked account's balance and transactions
-- are visible to the whole household (`household_super_account_ids()`), and any
-- member may write any super profile, so making a link is held to a joint account
-- or one the caller owns. A link the household already has can be saved again,
-- which is how a co-member edits the rest of the profile.

create function public.guard_super_account_link()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Security definer functions and referential actions run as the owner. An
  -- account the caller cannot read is refused with the ones they do not own.
  if current_user = 'authenticated'
    and new.linked_account_id is not null
    and not exists (
      select 1 from public.accounts a
      where a.id = new.linked_account_id
        and (a.owner_member_id is null or a.owner_member_id in (select public.current_member_ids()))
    )
    and not exists (
      select 1 from public.super_profile sp
      where sp.linked_account_id = new.linked_account_id
    )
  then
    raise exception 'super_account_not_yours' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

comment on function public.guard_super_account_link() is 'Refuses (`super_account_not_yours`) a member linking a co-member''s account from a super profile, which would show its balance and transactions to the household. A link the household already has can be saved again.';

create trigger guard_account_link before insert or update on public.super_profile
  for each row execute function public.guard_super_account_link();
