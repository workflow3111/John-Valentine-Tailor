This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
```

`npm run dev` starts a dedicated dev Chrome profile, opens ChatGPT there, starts Next.js, and then opens the local resume app in the same dev Chrome. It checks ports `3000` through `3010`, so it still opens the right app if Next.js moves to another port because `3000` is busy.

Create `profile1.txt`, `profile2.txt`, and `profile3.txt` in the project root using the same resume format as the old `resume.txt`. When you generate PDFs, the app tailors all three profiles, downloads all three PDFs, opens one new ChatGPT chat through the dev Chrome debugging port, inserts one prompt containing the job description and all three resumes, and presses Enter. If ChatGPT is logged out or the composer cannot be found, the app falls back to copying the combined prompt and showing it on the page.

You can also start the dev Chrome profile by itself:

```bash
./scripts/open-dev-chrome.sh
```

Useful environment overrides:

```bash
DEV_CHROME_PORT=9223 ./scripts/open-dev-chrome.sh
OPEN_DEV_CHROME=0 npm run dev
APP_URL=http://localhost:3001 PORT=3001 npm run dev
CHATGPT_AUTOMATION=0 npm run dev
```

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
# John-Valentine-Tailor
