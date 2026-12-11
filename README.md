# روسم تاتو — Rawsam Tattoo

موقع متجر روسم تاتو: rawsamtattoo.com

- `index.html` — المتجر (عربي + إنكليزي). يقرأ المنتجات من `/api/products` ويرسل الطلبات لبرنامج الإدارة والواتساب
- `admin/` — برنامج إدارة الطلبات للفروع: rawsamtattoo.com/admin
- `functions/api/[[path]].js` — السيرفر (Cloudflare Pages Function): المنتجات، الحسابات، الطلبات، الجملة، المفضلة، الإشعارات
- `db/` — جداول قاعدة البيانات (Cloudflare D1) والبيانات الأولية
- `products.json` — نسخة احتياطية من المنتجات (يُستخدم إذا السيرفر ما يرد)
- `img/` — صور المنتجات القديمة؛ الصور الجديدة تُرفع من برنامج الإدارة
- `privacy.html` — سياسة الخصوصية

الإعدادات على Cloudflare Pages: ربط `DB` (D1 rawsam-db) و `IMAGES` (KV rawsam-images)، والأسرار `VAPID_PRIVATE` و `SETUP_KEY`.
لا توضع كلمات سر أو مفاتيح داخل هذا المستودع.
