# Karrotz

**Your Everyday Rewards.**

Karrotz is a points board for parents. Reward chores, good behavior, obedience, attitude and schoolwork; take points away; run timed penalties such as time-outs or no screens; and let children spend points on rewards and timed privileges.

- **For parents only.** Children have no accounts and cannot open it.
- **Any number of families.** Each family is private. Parents sign up with email and password, and invite their partner with a one-time code.
- **Live for both parents.** A change on one phone shows up on the other within moments, with who made it.
- **Works like an app on a phone.** Add it to the Home Screen from Safari on iPhone or Chrome on Android.

It is a plain website (HTML, CSS and JavaScript, with no build step for the app itself), hosted free on GitHub Pages, with data in Google Firebase on its free plan.

## Features

- Board with a card per child: balance, today's points gained and lost, running timers, progress to the next reward.
- Points menu in four parts: ways to earn (by category, with optional daily limits and per-child assignment), deductions, timed penalties and rewards (optionally timed, like 30 minutes of tablet time).
- Activity groups: standard sets of activities you score through the day, such as Online classes (Disciplined, Obedient, Paid attention, Respectful…). Green activities add points and red ones take points away. Open a group from a child's card, pick one or more children and tap; each tap counts at once and can be undone. Parents create, rename, reorder and delete groups and their activities, and choose which children each group is for. The activity library has 15 ready-made groups to pick from (Online classes, School day, Homework time, Reading and learning, Morning routine, Bedtime, Mealtime, Chores, Screen time, Siblings and kindness, Manners and respect, Outings and car rides, Health and hygiene, Prayer and faith time, Sports and practice), each with positive and negative activities.
- A welcome guide for new families: add children with their ages and avatars, then pick activity groups from the library. Every step can be skipped.
- Teachers and helpers: invite a teacher, tutor, coach or grandparent with a code. They can give and take away points only for the children and activity groups you choose, and see only the points they gave. They can also make their own activity groups with their own rewards and penalties, and change or delete them. Parents see every point a teacher gives: a "From teachers today" line on each child's card, a "Given by" filter in History, and a per-teacher summary in Report. Parents can change or remove their access at any time.
- Email reports: send a child a daily, weekly, monthly, quarterly or yearly summary of their points, stars and activities (needs the one-time setup in step 4 below).
- Golden stars: every 100 points a child earns becomes a golden star (parents can change the number). Deductions and spending don't take stars away, so stars show long-term progress.
- Point value: give each point a money value in any of 20 currencies (for example 1 cent, or 2 cents). Balances, rewards and reports show the money value, and Redeem can pay points out as money.
- Award or deduct for several children at once, or type a one-off reason and amount.
- Undo after every action; delete any history entry and the points change back.
- History filtered by child and kind, with who made each change; copy as CSV.
- Reports for 7 days, 30 days or all time: earned and deducted by category, points spent, penalty minutes, and positive-to-correction ratio.
- Several families per parent (for example two households), with a switcher.
- Leave or delete a family, remove a parent (family owner), and delete your account.

## Set it up (about 15 minutes)

### 1. Create the Firebase project

1. Go to <https://console.firebase.google.com> and sign in with a Google account.
2. **Create a project.** Any name, such as `karrotz`. Google Analytics is not needed.
3. **Authentication:** Build → Authentication → Get started → Sign-in method → **Email/Password** → Enable → Save.
4. **Database:** Build → Firestore Database → Create database. Choose a location near you, and start in **production mode**.
5. **Security rules:** in Firestore Database → **Rules**, replace everything with the contents of [`firestore.rules`](firestore.rules) and click **Publish**. These rules are what keep each family's data private, so don't skip this step. Whenever an update changes `firestore.rules`, publish it again the same way.
6. **Web app settings:** Project settings (gear icon) → General → Your apps → the **web** icon (`</>`). Name it `Karrotz` (no Firebase Hosting needed) → Register. Copy the `firebaseConfig` values it shows into [`firebase-config.js`](firebase-config.js). These values are not secret; anyone can see them in a website's code.

### 2. Publish on GitHub Pages

1. Put these files in a **public** GitHub repository (GitHub Pages is free for public repositories).
2. Repository → Settings → Pages → Source: **Deploy from a branch** → Branch: `main`, folder `/ (root)` → Save.
3. After a minute the site is at `https://<your-username>.github.io/<repository-name>/`.
4. Back in Firebase: Authentication → Settings → **Authorized domains** → Add domain → `<your-username>.github.io`.

### 3. Start using it

1. Open the site, choose **Create an account**, and create your family.
2. Add your children, then **Load starter menu** in Setup (or build your own).
3. Setup → Parents → **Invite a parent** and send the code or link to your partner.
4. On iPhone: open the site in Safari → Share → **Add to Home Screen**.

### 4. Turn on email reports (optional, about 15 minutes)

Karrotz runs in the browser, so a small scheduled job in this GitHub repository sends the emails. It runs every hour and sends each family's reports in the evening of their own time zone. Until you add the secrets below it does nothing.

1. **A key for Firebase.** In the Firebase console open **Project settings → Service accounts**, click **Generate new private key** and confirm. A `.json` file downloads. Keep it private: it gives full access to the database.
2. **An email account to send from.** A separate Gmail account (for example one made just for Karrotz) works well. Turn on **2-Step Verification** for it, then create an **App password** at myaccount.google.com/apppasswords. Gmail sends up to about 500 emails a day.
3. **Add the secrets to GitHub.** In this repository open **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `FIREBASE_SERVICE_ACCOUNT`: the whole contents of the `.json` file
   - `SMTP_USER`: the Gmail address
   - `SMTP_PASS`: the 16-letter app password
   - optional `MAIL_FROM`, for example `Karrotz <karrotz.reports@gmail.com>`; for another provider also `SMTP_HOST` and `SMTP_PORT`
4. **Check it.** Open **Actions → Email reports → Run workflow**. The log says how many reports were sent; it never shows names or addresses.

GitHub pauses scheduled jobs in a repository with no changes for 60 days. If that happens, open **Actions → Email reports** and click **Enable workflow**.

## Costs and limits

Firebase's free Spark plan needs no credit card and allows roughly 50,000 database reads and 20,000 writes a day, shared by everyone using your copy. The app keeps only the last 8 days of history live and loads older history on request, so a family uses a few hundred reads each time it opens the app. That is plenty for your own family and a good number of others. If many families use your copy, switch the project to the pay-as-you-go Blaze plan, which costs a few cents per 100,000 reads; set a budget alert in Google Cloud when you do.

## Privacy

- Each family's data (children's first names, points, history and timers) is stored in your Firebase project and can be read only by the parents in that family. This is enforced on the server by `firestore.rules`, not just hidden in the app.
- Whoever owns the Firebase project can see all data in the Firebase console. If you let other families use your copy, tell them that, and consider writing a short privacy notice.
- Deleting a family, or deleting an account that is the last parent in a family, erases that family's data.

## Development

```bash
npm install
npm run test:rules        # security rules tests on the Firestore emulator (needs Java 21+)
npm run emulators         # local Auth and Firestore emulators
```

To try the app against the emulators, serve the folder locally (for example `python3 -m http.server 5173`), use a `firebase-config.js` with `projectId: 'demo-karrotz'`, and open `http://localhost:5173/?emu`.

The Firebase SDK is bundled into `vendor/firebase.js` from `src/firebase-entry.js`. To update it, change the `firebase` version in `package.json`, run `npm install`, then `npm run build:firebase`.

## Data layout

| Path | What it holds |
| --- | --- |
| `families/{id}` | Family name, owner, parent ids and display names |
| `families/{id}/kids` | Each child's name, color, running point balance (`bal`) and points earned toward golden stars (`earned`) |
| `families/{id}/items` | The points menu, activity groups (`type: 'group'`, with their activities in `acts`) and the point value (`items/settings`: `per`, `cur`) |
| `families/{id}/log` | Every award, deduction, penalty and reward, with the parent who made it |
| `families/{id}/timers` | Running penalty and reward timers |
| `families/{id}/helpers/{uid}` | Teachers and helpers, with the children and activity groups they may use |
| `families/{id}/reports/{kid}` | A child's email-report settings (parents only) |
| `invites/{code}` | One-time invite codes for parents or helpers, valid for 7 days |
