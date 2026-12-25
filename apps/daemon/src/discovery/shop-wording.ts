/**
 * The catalog's questions as a shop owner would ask them. The corpus keeps its exact terms for the people who build;
 * what is shown names no law, queue or database term. An option id with no words here keeps the catalog's label.
 */

export interface ShopWording {
  readonly label: string;
  readonly question: string;
  readonly why: string;
  readonly options: Readonly<Record<string, string>>;
}

const wording = (label: string, question: string, why: string, options: Readonly<Record<string, string>>): ShopWording => ({
  label,
  question,
  why,
  options,
});

export const SHOP_WORDING: Readonly<Record<string, ShopWording>> = {
  "privacy.class": wording(
    "Details about people",
    "What details about people will the app keep?",
    "Health, money and children's details need more care than a name and a phone number.",
    {
      no_personal_data: "Nothing about people",
      basic_contact_data: "Names, phone numbers or e-mail addresses",
      regulated_personal_data: "Health, money or children's details",
    },
  ),
  "privacy.activation": wording(
    "Deleting someone's details",
    "If someone asks you to delete their details, what should happen?",
    "So you can keep your word to a customer who asks.",
    {
      hard_delete: "Delete them straight away",
      soft_delete_30_day: "Hide them, then delete them after 30 days",
      export_then_delete: "Give them a copy first, then delete",
    },
  ),
  "privacy.audit_log": wording(
    "Record of changes",
    "Should the record of who changed what name the people?",
    "A record that never changes should not hold details you may have to delete.",
    {
      immutable_plain_email: "Yes, with their e-mail addresses, kept for good",
      anonymized_actor_id: "No names or e-mail addresses in it",
    },
  ),
  "privacy.worker_retries": wording(
    "Trying again",
    "If something the app does by itself fails, should it try again?",
    "Trying again must not do the same thing twice.",
    { idempotent_workers: "Try again, without doing anything twice", unchecked_retries: "Try again, even if it may happen twice" },
  ),
  "privacy.abuse_posture": wording(
    "Too many tries",
    "Should the app slow down someone who keeps trying again and again?",
    "It stops someone guessing their way in or filling your list with junk.",
    { edge_and_app_limits: "Yes, slow them down", no_limit: "No limit" },
  ),
  "privacy.backup_dr": wording(
    "If the computer breaks",
    "If the computer breaks, how sure must you be that nothing is lost?",
    "Decides how often copies are made and checked.",
    { defined_rpo_rto: "Keep recent copies and check they can be brought back", no_drill: "Keep copies, without checking them" },
  ),
  "messaging.activation": wording(
    "How messages are sent",
    "How should the app send messages to people?",
    "Decides what has to be set up before anything can be sent.",
    { transactional_email: "By e-mail", in_app_bell: "Only inside the app", sms_push_slack: "By text message or phone alerts" },
  ),
  "messaging.opt_out": wording(
    "Stopping messages",
    "Can people choose to stop getting your messages?",
    "People expect to be able to turn messages off.",
    { per_channel_opt_out: "Yes, they can turn them off", forced_send: "No, they always get them" },
  ),
  "messaging.delivery_failure": wording(
    "Messages that do not arrive",
    "If a message cannot be sent, what should happen?",
    "So a customer is not left waiting without you knowing.",
    { retry_then_dead_letter: "Try again, then show me that it failed", drop_on_failure: "Give up without telling me" },
  ),
  "messaging.rate_limits": wording(
    "Message limit",
    "Should there be a limit on how many messages one person gets?",
    "Stops the app from flooding someone by mistake.",
    { per_recipient_cap: "Yes, a sensible limit", unlimited: "No limit" },
  ),
  "data.storage.engine": wording(
    "Where information is kept",
    "How should the app keep your information?",
    "A simple file on your computer is enough for most shops.",
    {
      sqlite_relational: "In a simple file on the computer (SQLite)",
      postgres_relational: "In a database server (PostgreSQL)",
      document_store: "As free-form documents",
    },
  ),
  "data.ownership": wording(
    "Deleting things",
    "When something is deleted, should it be gone for good?",
    "Decides whether a mistake can be taken back.",
    {
      owner_soft_delete: "Hide it, so it can be brought back",
      owner_hard_delete: "Delete it for good",
      retain_for_period: "Keep it for a while, then delete it",
    },
  ),
  "data.concurrency": wording(
    "Two people at once",
    "If two people change the same thing at once, what should happen?",
    "Decides whether someone's change can be lost.",
    { last_save_wins: "The last save wins", reject_stale_save: "Warn the second person", lock_the_row: "Only one person can edit at a time" },
  ),
  "data.money_storage": wording(
    "Money",
    "Does the app keep prices or payments?",
    "Money has to add up exactly.",
    { integer_minor_utc: "Yes, exact to the last coin", decimal_local: "Yes, in your local money and time", no_money: "No money is kept" },
  ),
  "data.backup": wording(
    "Backups",
    "How should your information be backed up?",
    "Decides how you get your information back after a problem.",
    {
      copy_the_file: "Copy one file now and then",
      scheduled_backups: "Copy it by itself on a schedule",
      rehearsed_restore: "Copy it by itself, and check it can be brought back",
    },
  ),
  "tenancy.model": wording(
    "Who it is for",
    "Is this for your business only, or for many separate businesses?",
    "Many businesses must never see each other's information.",
    { single_space: "Just mine", many_spaces: "Many separate businesses", not_in_this_release: "Just mine for now" },
  ),
  "time.jobs_and_zones": wording(
    "Set times",
    "Does anything have to happen at a set time?",
    "Decides whether the app needs to watch the clock.",
    { no_clock_rules: "No clock rules", one_zone_cutoffs: "Yes, by your local time", many_zones: "Yes, for people in different time zones" },
  ),
  "audit.history": wording(
    "Past changes",
    "Do you need to see past changes or undo them?",
    "Decides whether the app remembers what was there before.",
    { no_history: "No history", undo_recent: "Undo the last change", full_audit: "Keep every change" },
  ),
  "integrations.external": wording(
    "Other services",
    "Should the app connect to another service, such as a payment or calendar service?",
    "Each service needs its own account and can cost money.",
    { none: "No, it works on its own", one_named_service: "One service", several_services: "Several services" },
  ),
  "constraints.deadline_budget": wording(
    "Running costs",
    "Should the app stay free to run, with no paid services?",
    "So that nothing costs you money each month.",
    { local_only: "Free to run", managed_services: "Paid services are fine" },
  ),
  "deploy.target": wording(
    "Where it runs",
    "Where should the app run?",
    "Decides whether it is only on your computer or reachable from elsewhere.",
    { local_machine: "On your own computer (others who use it must be on your Wi-Fi)", managed_host: "On the internet, through a hosting company", own_servers: "On your own server" },
  ),
  "auth.needed": wording(
    "Signing in",
    "Do people need to sign in, and how?",
    "Decides who can see and change things.",
    { public_anonymous: "No sign-in", magic_link: "A sign-in link sent by e-mail", password: "A password", oauth_sso: "With Google or a similar account" },
  ),
  "auth.roles": wording(
    "Who may do what",
    "Can some people do more than others?",
    "Decides what each person is allowed to change.",
    { single_role: "Everyone can do the same", rbac: "Owner and staff can do different things", ownership: "People change only their own things" },
  ),
};
