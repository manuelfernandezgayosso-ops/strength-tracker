// Connection details for the group's Supabase project.
// Both values come from Supabase > Project Settings > API.
// The "anon public" key is meant to be public: the database's security rules
// (see supabase-setup.sql) are what keep the data private to signed-in members.
window.APP_CONFIG = {
  SUPABASE_URL: "PASTE_PROJECT_URL_HERE",
  SUPABASE_ANON_KEY: "PASTE_ANON_KEY_HERE",
};
