import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { env } from '../config/env.js';

const supabaseUrl = env.SUPABASE_URL || process.env.SUPABASE_URL || 'https://tdcpwobhjluomxivdifv.supabase.co';
const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '';

export const supabase: SupabaseClient = createClient(supabaseUrl, supabaseKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});
