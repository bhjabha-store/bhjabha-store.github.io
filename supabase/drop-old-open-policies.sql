-- ============================================================================
-- مسح القواعد القديمة المفتوحة في Supabase — متجر بحجابها
-- يُشغَّل مرة واحدة: SQL Editor ← New query ← الصق الملف كله ← Run
-- آمن لإعادة التشغيل، ولا يحذف ولا يبدّل حتى بيانات.
--
-- كل جدول كان فيه قاعدة قديمة اسمها «Allow public access to ...» تسمح لأي حد
-- بكل شي. حالياً ما تضرّش لأن صلاحيات الزوار مسحوبة (security.sql)، لكن لو
-- رجعت الصلاحيات بالغلط كل شي ينفتح. هذا الملف يمسح القواعد السبعة هذي بس.
--
-- اللي يقعد يخدم كيف ما كان (له قواعده الخاصة، أو يمر عبر دوال آمنة):
--   - المنظومة بحساب المدير: قراءة وحفظ البيانات، الطلبات، التسويات، الكتالوج، النسخ الاحتياطية
--   - المتجر: قراءة الكتالوج وإرسال الطلب (دالة place_store_order)
--   - بوابة المندوبين: الدخول والتسوية وعدم الاستلام (دوال courier_login و courier_submit)
--   - تتبع الطلب (دالة track_orders) وإشعارات تيليجرام
-- ============================================================================

drop policy if exists "Allow public access to app_state" on public.app_state;
drop policy if exists "Allow public access to courier_invoices" on public.courier_invoices;
drop policy if exists "Allow public access to courier_returns" on public.courier_returns;
drop policy if exists "Allow public access to courier_settlements" on public.courier_settlements;
drop policy if exists "Allow public access to customer_orders" on public.customer_orders;
drop policy if exists "Allow public access to public_catalog" on public.public_catalog;
drop policy if exists "Allow public access to state_backups" on public.state_backups;

notify pgrst, 'reload schema';
