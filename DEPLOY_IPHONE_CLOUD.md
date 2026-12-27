# คู่มือขึ้นระบบ Cloud ฟรี และติดตั้งใช้งาน MyGym Diary บน iPhone (PWA)

คู่มือทีละขั้นสำหรับนำ **MyGym Diary** ขึ้นออนไลน์แบบ HTTPS เพื่อให้เปิดใช้งานบน **iPhone (Safari PWA)** ได้ทุกที่ และซิงก์ข้อมูลข้ามเครื่องอย่างปลอดภัยด้วยฐานข้อมูล **Supabase PostgreSQL**

---

## ภาพรวมสถาปัตยกรรม (ฟรี 100% สำหรับใช้งานส่วนตัว)

- **Database (ฐานข้อมูล):** [Supabase](https://supabase.com) — PostgreSQL ฟรี (เลือก Region `Southeast Asia (Singapore)` ใกล้ไทย เร็วมาก)
- **App Hosting (เซิร์ฟเวอร์แอป):** เลือกได้ 1 จาก 2 ทาง:
  - **Render (แนะนำ — ฟรี + Blueprint 1 คลิก)** อ่านไฟล์ `render.yaml` อัตโนมัติ
  - **Railway (ทางเลือก — ตื่นไว ไม่มี Cold Start ยาว)** อ่านไฟล์ `Dockerfile` + `railway.json` อัตโนมัติ
- **iPhone App:** เปิดลิงก์ HTTPS ผ่าน **Safari** แล้วกด **Add to Home Screen** เพื่อใช้งานเหมือนแอปบนเครื่อง

---

## ขั้นที่ 1: สร้างฐานข้อมูลฟรีบน Supabase (PostgreSQL)

1. เข้าไปที่ [https://supabase.com](https://supabase.com) และสมัครสมาชิก / ล็อกอิน (ใช้บัญชี GitHub ได้)
2. กด **New Project**
   - **Name:** `mygym-diary`
   - **Database Password:** ตั้งรหัสผ่านที่ปลอดภัยและ**จดเก็บไว้** (แนะนำให้ใช้ตัวอักษรภาษาอังกฤษ + ตัวเลข เพื่อลดปัญหา URL-encode)
   - **Region:** เลือก **`Southeast Asia (Singapore)`** เพื่อความเร็วสูงสุดในประเทศไทย
   - กด **Create new project** แล้วรอประมาณ 1–2 นาทีจนสร้างเสร็จ
3. เมื่อเข้าหน้า Dashboard ของโปรเจกต์แล้ว กดปุ่ม **Connect** (ด้านบนของหน้า)
4. ในแท็บ **Connection String** เลือก Type เป็น **URI** และเลือกโหมดเชื่อมต่อที่รองรับ IPv4:
   - **Session Pooler (แนะนำ — พอร์ต `5432`)** เช่น:
     ```text
     postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres
     ```
   - หรือ **Transaction Pooler (พอร์ต `6543`)** เช่น:
     ```text
     postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres
     ```
   > **หมายเหตุ:** ระบบหลังบ้าน (`app/database.py`) รองรับทั้ง **Session Pooler (`:5432`)** และ **Transaction Pooler (`:6543`)** รวมถึงจะแปลง `postgres://` เป็น `postgresql+psycopg://`, ตัด `?pgbouncer=true` ที่ไดรเวอร์ไม่รองรับออก และปิด prepared statements อัตโนมัติให้เรียบร้อย
5. คัดลอก URI เก็บไว้ แล้ว**แทนที่ `[YOUR-PASSWORD]`** ด้วยรหัสผ่านฐานข้อมูลจริงที่คุณตั้งในข้อ 2
   > **เคล็ดลับเรื่องอักขระพิเศษ:** หากในรหัสผ่านมีอักขระพิเศษ ต้องแปลงเป็น URL-encode ก่อนวางใน URI เช่น:
   > - `@` → `%40`
   > - `#` → `%23`
   > - `/` → `%2F`
   > - `?` → `%3F`
   > - `%` → `%25`

---

## ขั้นที่ 2: อัปโหลดโค้ดขึ้น GitHub

1. สร้าง Repository ใหม่บน [https://github.com/new](https://github.com/new) (แนะนำตั้งเป็น **Private** เพื่อความเป็นส่วนตัว) เช่นชื่อ `MyDairy` — **ไม่ต้อง**ติ๊กเพิ่ม README หรือ `.gitignore`
2. เปิด Terminal ในโฟลเดอร์โปรเจกต์ `/Users/khunphutp/Desktop/ME/MyDairy` แล้วรันคำสั่ง:

```bash
# ตรวจสอบว่ายังไม่มีไฟล์ .env หรือไฟล์ฐานข้อมูลหลุดเข้า git
git status

# ผูกกับ GitHub Repository ของคุณ (เปลี่ยน <username> และ <repo> เป็นของคุณ)
git remote add origin https://github.com/<username>/<repo>.git

# อัปโหลดโค้ดขึ้น branch main
git push -u origin main
```

---

## ขั้นที่ 3A: Deploy ฟรีบน Render (แนะนำ — ใช้ `render.yaml` 1 คลิก)

โปรเจกต์นี้เตรียมไฟล์ [`render.yaml`](./render.yaml) และ [`Dockerfile`](./Dockerfile) ไว้พร้อมแล้ว

1. เข้าไปที่ [https://dashboard.render.com](https://dashboard.render.com) และล็อกอินด้วยบัญชี GitHub
2. กด **New +** → เลือก **Blueprint**
3. เลือก Repository `MyDairy` ที่เพิ่งอัปโหลดขึ้น GitHub แล้วกด **Connect**
4. Render จะอ่านไฟล์ `render.yaml` ให้อัตโนมัติ โดยตั้งค่าให้ครบ:
   - Service Name: `mygym-diary` (`runtime: docker`, `plan: free`)
   - Health Check: `/api/v1/health`
   - `ENVIRONMENT=production`
   - `JWT_SECRET_KEY`: **Render สร้างคีย์สุ่มความยาวปลอดภัยให้อัตโนมัติ (`generateValue: true`)**
5. กรอกค่า Environment Variables อีก 2 ตัวที่เหลือในหน้าตั้งค่าของ Render:
   - **`DATABASE_URL`**: วาง Supabase PostgreSQL URI จากขั้นที่ 1 (ที่แทนที่รหัสผ่านจริงแล้ว)
   - **`CORS_ORIGINS`**: ใส่ URL HTTPS ของแอปบน Render เช่น
     ```text
     https://mygym-diary.onrender.com
     ```
     *(หมายเหตุ: **ไม่ต้องใส่ `/` ต่อท้าย** และหากชื่อ URL จริงที่ Render ให้มามีตัวอักษรต่อท้าย เช่น `https://mygym-diary-xxxx.onrender.com` ให้กลับมาอัปเดต `CORS_ORIGINS` ในเมนู Environment ให้ตรงเป๊ะแล้วกด Save Changes)*
6. กด **Apply / Deploy** แล้วรอ Build Docker ประมาณ 2–4 นาที
7. เมื่อขึ้นสถานะ **Live** ให้ทดสอบเปิดลิงก์:
   ```text
   https://<ชื่อแอปของคุณ>.onrender.com/api/v1/health
   ```
   หากขึ้น `{"status":"ok","database":"connected"}` แสดงว่าพร้อมใช้งานสมบูรณ์!

> **ข้อควรทราบสำหรับ Render Free Tier:**
> แพ็กเกจฟรีของ Render จะพักเครื่อง (Sleep) อัตโนมัติเมื่อไม่มีการใช้งานครบ 15 นาที เมื่อเปิดแอปครั้งแรกหลังพักเครื่องจะใช้เวลาปลุกราว **30–50 วินาที** จากนั้นจะใช้งานลื่นไหลปกติ และข้อมูลทั้งหมดอยู่ใน Supabase ไม่หายแน่นอน

---

## ขั้นที่ 3B: Deploy บน Railway (ทางเลือก — ตื่นไว ไม่มี Cold Start ยาว)

หากต้องการให้แอปเปิดติดทันทีโดยไม่มีช่วงตื่นจาก Sleep ของ Render Free Tier สามารถใช้ **Railway** ซึ่งอ่าน [`Dockerfile`](./Dockerfile) และ [`railway.json`](./railway.json) อัตโนมัติได้ทันที

1. เข้าไปที่ [https://railway.com](https://railway.com) และล็อกอินด้วย GitHub
2. กด **New Project** → **Deploy from GitHub Repo** → เลือก Repository `MyDairy`
3. สร้าง `JWT_SECRET_KEY` (อย่างน้อย 32 ตัวอักษร) ในเครื่องของคุณด้วยคำสั่ง:
   ```bash
   python3 -c "import secrets; print(secrets.token_urlsafe(48))"
   ```
4. ใน Service ของ Railway ไปที่แท็บ **Settings → Networking → Generate Domain** เพื่อรับลิงก์ HTTPS เช่น `https://mygym-diary-production.up.railway.app`
5. ไปที่แท็บ **Variables** แล้วเพิ่มตัวแปรให้ครบ 4 ตัว:
   - **`ENVIRONMENT`** = `production`
   - **`DATABASE_URL`** = Supabase PostgreSQL URI จากขั้นที่ 1 (แทนที่รหัสผ่านจริงแล้ว)
   - **`JWT_SECRET_KEY`** = ค่าสุ่มที่สร้างจากข้อ 3
   - **`CORS_ORIGINS`** = ลิงก์ HTTPS จากข้อ 4 (เช่น `https://mygym-diary-production.up.railway.app` — **ไม่มี `/` ต่อท้าย**)
6. Railway จะ Build & Deploy อัตโนมัติ และตรวจ `/api/v1/health` ให้เรียบร้อย ทดสอบเปิด `https://<domain-ของคุณ>/api/v1/health` เพื่อยืนยันว่าได้ `{"status":"ok","database":"connected"}`

---

## ขั้นที่ 4: ติดตั้งและใช้งานบน iPhone (Safari PWA)

1. เปิดแอป **Safari** บน iPhone (ต้องใช้ Safari เพื่อให้ติดตั้งลงหน้าจอโฮมแบบเต็มจอได้)
2. เข้าไปที่ลิงก์ HTTPS ของแอปคุณ (จาก Render หรือ Railway)
3. แตะปุ่ม **Share** (ไอคอนสี่เหลี่ยมมีลูกศรชี้ขึ้นด้านล่างจอ)
4. เลื่อนลงแล้วแตะ **Add to Home Screen (เพิ่มไปยังหน้าจอโฮม)** → ตั้งชื่อ `MyGym Diary` → กด **Add**
5. เปิดแอป **MyGym Diary** จากไอคอนบนหน้าจอโฮม iPhone:
   - **สมัครสมาชิก / เข้าสู่ระบบ:** ใช้อีเมลและรหัสผ่าน (อย่างน้อย 8 ตัวอักษร) เพื่อเก็บข้อมูลแยกบัญชีอย่างปลอดภัยและซิงก์ข้ามทุกอุปกรณ์
   - **ตั้งค่าสมาชิกยิม 1 ปี:** ไปที่หน้า **สถิติ & ตั้งค่า** กรอกค่าสมาชิกรายปี วันเริ่มต้น–สิ้นสุด และเป้าหมายต่อสัปดาห์ (เช่น 3 ครั้ง/สัปดาห์) เพื่อคำนวณความคุ้มค่าต่อครั้ง (Cost per Visit) แบบเรียลไทม์
   - **ตั้งแจ้งเตือน & ซิงก์เข้า Apple Calendar:** ไปที่หน้า **ตาราง & เตือน**
     - กำหนดวัน–เวลาที่วางแผนเข้ายิมประจำสัปดาห์ และจำนวนวันที่หายไปก่อนแจ้งเตือน
     - เปิดการแจ้งเตือนในแอป (Notification)
     - กดปุ่ม **ดาวน์โหลดไฟล์ `.ics`** แล้วเลือก **Add All (เพิ่มทั้งหมด)** เพื่อนำตารางเข้ายิมเข้า **Apple Calendar** พร้อมระบบเตือนล่วงหน้า **30 นาที** บน iPhone / Apple Watch อัตโนมัติ!

---

## หมายเหตุสำคัญเรื่องความปลอดภัย

- **ห้าม commit ไฟล์ `.env` ขึ้น GitHub เด็ดขาด** (ไฟล์ `.gitignore` และ `.dockerignore` บล็อกไว้แล้ว แต่ควรตรวจสอบด้วย `git status` ทุกครั้งก่อน push)
- **ใช้รหัสผ่านฐานข้อมูลที่ไม่ซ้ำใคร** สำหรับ Supabase และไม่แชร์ค่า `DATABASE_URL` หรือ `JWT_SECRET_KEY` ให้ผู้อื่น
- **อย่าตั้ง `CORS_ORIGINS=*` ในโหมด `production`** ระบบจะปฏิเสธการสตาร์ทอัตโนมัติเพื่อป้องกันปัญหาความปลอดภัย ให้ระบุเป็นโดเมน HTTPS จริงของคุณเท่านั้น
- หากเปลี่ยนรหัสผ่าน Supabase หรือเปลี่ยนโดเมนในอนาคต ให้อัปเดตในหน้า **Environment / Variables** ของ Render หรือ Railway แล้วสั่ง Redeploy

---

## การแก้ปัญหาที่พบบ่อย (Troubleshooting)

| อาการที่พบ | สาเหตุที่เป็นไปได้ | วิธีแก้ไข |
| --- | --- | --- |
| Build ผ่านแต่แอป Start ไม่ติด (`ValueError: JWT_SECRET_KEY`) | ยังไม่ได้ตั้ง `JWT_SECRET_KEY` หรือสั้นกว่า 32 ตัวอักษร | ตั้ง `JWT_SECRET_KEY` ด้วยคีย์สุ่ม >= 32 ตัวอักษร (Render ใช้ `generateValue: true` ให้อัตโนมัติ) |
| เปิดหน้าเว็บได้แต่ล็อกอิน/เรียก API ติด CORS | `CORS_ORIGINS` ไม่ตรงกับ URL จริง หรือเผลอใส่ `/` ต่อท้าย | ตั้ง `CORS_ORIGINS` ให้ตรงกับ URL หน้าเว็บเป๊ะ ๆ เช่น `https://mygym-diary.onrender.com` ไม่มี `/` ต่อท้าย |
| เชื่อมฐานข้อมูล Supabase ไม่ได้ (`password authentication failed` หรือ URL parse error) | ลืมแทนที่ `[YOUR-PASSWORD]` หรือรหัสผ่านมีอักขระพิเศษที่ไม่ได้ URL-encode | แทนที่รหัสผ่านจริง และ URL-encode อักขระพิเศษ เช่น `@` → `%40`, `#` → `%23` |
| Render ใช้เวลาเปิดนาน 30–50 วินาทีในครั้งแรก | Render Free Tier ปลุกคอนเทนเนอร์จากโหมด Sleep | รอสักครู่แล้วรีเฟรช หรือย้ายไปใช้ Railway (ขั้นที่ 3B) |
