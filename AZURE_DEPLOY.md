# Деплой AITU SIGNAL на Microsoft Azure (Azure for Students)

Этот проект состоит из 2 статических страниц (`public/index.html` — страница входа Microsoft, `public/dashboard.html` — личный кабинет с симулятором оценок) и идеально подходит для бесплатного хостинга **Azure Static Web Apps** по студенческой подписке **Azure for Students** (доступно из любой точки мира по HTTPS).

---

## Шаг 1. Регистрация приложения в Microsoft Entra ID (для входа через `@astanait.edu.kz`)

1. Откройте [Azure Portal](https://portal.azure.com/) под вашей студенческой подпиской.
2. В поиске сверху введите **Microsoft Entra ID** → откройте слева **App registrations** → нажмите **+ New registration**.
3. Заполните форму:
   - **Name**: `aitu-signal-grades` (любое название).
   - **Supported account types**: выберите **Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant)** — это позволит входить студентам с их университетской почтой `@astanait.edu.kz` без участия IT-администратора вуза.
   - **Redirect URI**:
     - Платформа: **Single-page application (SPA)**
     - URL (для локального теста): `http://localhost:8000/`
4. Нажмите **Register**.
5. На странице обзора приложения скопируйте **Application (client) ID** (выглядит примерно так: `12345678-abcd-ef01-2345-6789abcdef01`).

---

## Шаг 2. Подключение Client ID к сайту

Есть два способа:
- **Для локального теста прямо сейчас**: откройте `http://localhost:8000`, вставьте ваш **Client ID** прямо в панель `AZURE ENTRA ID // APP REGISTRATION` на 1-й странице и нажмите **СОХРАНИТЬ ID**.
- **Для публикации на Azure (чтобы работало у всех пользователей)**:
  Откройте файл `public/auth-config.js` и вставьте ваш Client ID в строку:
  ```js
  DEFAULT_CLIENT_ID: "ваш-application-client-id-сюда",
  ```

---

## Шаг 3. Хостинг на Microsoft Azure Static Web Apps (бесплатно)

1. Загрузите эту папку проекта в свой репозиторий на **GitHub** (`git init`, `git add .`, `git commit`, `git push`).
2. В [Azure Portal](https://portal.azure.com/) нажмите **Create a resource** → найдите **Static Web App** → **Create**.
3. Настройте параметры:
   - **Subscription**: `Azure for Students`
   - **Plan type**: **Free** (бесплатный тариф с автоматическим HTTPS и глобальным CDN)
   - **Deployment source**: `GitHub` → выберите ваш репозиторий и ветку (`main`).
   - **Build Presets**: `Custom`
   - **App location**: `public`
   - **Api location**: `api` *(подключает серверную Azure Function `/api/moodle-sync` для синхронизации оценок с Moodle)*
   - **Output location**: *(оставьте пустым)*
4. Нажмите **Review + create** → **Create**. Через 1–2 минуты Azure выдаст публичный URL вида:
   `https://<имя-вашего-сайта>.azurestaticapps.net/`

---

## Шаг 4. Добавление боевого Redirect URI в Entra ID

1. Вернитесь в **Microsoft Entra ID → App registrations → ваше приложение → Authentication**.
2. В блоке **Single-page application** нажмите **Add URI** и добавьте ваш Azure-адрес:
   `https://<имя-вашего-сайта>.azurestaticapps.net/`
3. Нажмите **Save**.

Готово! Теперь любой студент Astana IT University может открыть ваш сайт из любой точки мира и войти под своей университетской учетной записью Microsoft (`@astanait.edu.kz`).
