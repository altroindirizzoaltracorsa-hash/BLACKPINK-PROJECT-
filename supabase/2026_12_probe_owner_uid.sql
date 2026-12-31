set default_transaction_read_only = on;
\echo '=== the owner app_user_id, in full (their own account, already on the public board) ==='
select distinct app_user_id
  from public.linked_accounts
 where lower(source_username) in ('alice9629','demibandwout','alice2996','lovesickblink16');
\echo 'done.'
rollback;
