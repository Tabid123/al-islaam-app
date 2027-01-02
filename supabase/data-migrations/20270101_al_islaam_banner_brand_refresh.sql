-- Data-only refresh of six active banners that displayed the old Riyokaab branding.
-- Publish the referenced static asset files to Cloudflare before running this.
-- Guard against overwriting banner edits made since the logo refresh was prepared.
UPDATE public.banners_config AS b
SET banner_image = replacements.new_url
FROM (VALUES
  ('a389d9c7-ec61-43ec-bc32-e471894763c8'::uuid, 'https://iwdtpouuxbzqhcqhujfv.supabase.co/storage/v1/object/public/banners/migrated/banners_config/a389d9c7-ec61-43ec-bc32-e471894763c8-1789136854377_lsnrwlnedrg.jpeg', 'https://alislaam.app/storage/banners/rebranded/al-islaam-0.jpg'),
  ('afa198c5-3db9-4303-a94c-42305088438d'::uuid, 'https://iwdtpouuxbzqhcqhujfv.supabase.co/storage/v1/object/public/banners/migrated/banners_config/afa198c5-3db9-4303-a94c-42305088438d-1789137139862_nn9antkfq9.jpeg', 'https://alislaam.app/storage/banners/rebranded/al-islaam-1.jpg'),
  ('38271921-f47c-47ab-aa84-7124207c5f55'::uuid, 'https://iwdtpouuxbzqhcqhujfv.supabase.co/storage/v1/object/public/banners/migrated/banners_config/38271921-f47c-47ab-aa84-7124207c5f55-1789137644603_hx3zrey2m7.jpeg', 'https://alislaam.app/storage/banners/rebranded/al-islaam-2.jpg'),
  ('9d4a7cb6-1f35-47f9-9ab7-cdefdaf2355f'::uuid, 'https://iwdtpouuxbzqhcqhujfv.supabase.co/storage/v1/object/public/banners/migrated/banners_config/9d4a7cb6-1f35-47f9-9ab7-cdefdaf2355f-1789136353124_fpfkf1qbarv.jpeg', 'https://alislaam.app/storage/banners/rebranded/al-islaam-4.jpg'),
  ('116f83f6-f04f-4925-b8a3-c325ee0c33b7'::uuid, 'https://iwdtpouuxbzqhcqhujfv.supabase.co/storage/v1/object/public/banners/migrated/banners_config/116f83f6-f04f-4925-b8a3-c325ee0c33b7-1789135476043_86f1hjuhk2i.jpeg', 'https://alislaam.app/storage/banners/rebranded/al-islaam-5.jpg'),
  ('3583ebf3-3cc2-4d3f-ab2a-d182fe7bca99'::uuid, 'https://iwdtpouuxbzqhcqhujfv.supabase.co/storage/v1/object/public/banners/migrated/banners_config/3583ebf3-3cc2-4d3f-ab2a-d182fe7bca99-1789135180558_poxqrz3o9c.jpeg', 'https://alislaam.app/storage/banners/rebranded/al-islaam-6.jpg')
) AS replacements(id, old_url, new_url)
WHERE b.id = replacements.id
  AND b.banner_image = replacements.old_url
  AND b.is_active = true
RETURNING b.id, b.banner_image;
