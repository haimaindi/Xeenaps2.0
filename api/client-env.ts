/**
 * PUBLIC CLIENT CONFIG API: /api/client-env & /api/config/public
 * Exposes only safe public credentials (Supabase URL & Anon Key)
 * to allow runtime client configuration without baking secrets at build-time.
 */

import { getPublicPrimaryS3Metadata } from './_utils/serverS3';

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const supabaseUrl = String(
    process.env.VITE_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    ''
  ).trim();

  const supabaseAnonKey = String(
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ''
  ).trim();

  const primaryStorage = getPublicPrimaryS3Metadata();

  return res.status(200).json({
    status: 'success',
    supabaseUrl,
    supabaseAnonKey,
    primaryStorage,
  });
}
