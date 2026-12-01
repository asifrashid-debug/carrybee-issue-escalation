-- Production hardening: the app reads/writes application data only in server routes
-- using the service-role key. Do not let anon/authenticated users access every row.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'escalations','hub_master','category_master','users_roles','audit_log',
    'sync_log','app_config','issue_counter','followups','sla_settings',
    'kam_feedback_justifications','pick_justifications','business_master',
    'business_upload_log','business_master_changes','masters_audit_log',
    'notifications','ops_issues','ir_category_master','mx_api_requests',
    'push_subscriptions','google_sheet_rows'
  ] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS pilot_all ON public.%I', t);
    END IF;
  END LOOP;
END $$;
