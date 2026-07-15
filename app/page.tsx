'use client';
import { FormEvent, useState } from 'react';

type ChatGptAutomationResult = {
  ok: boolean;
  message: string;
  tabUrl?: string;
  details?: string;
};

type GeneratedProfile = {
  profileFile: string;
  profileLabel: string;
  candidateName?: string;
  fileName: string;
  pdfBase64: string;
  tailoredResumeText: string;
  chatGptPrompt?: string;
  chatGptAutomation?: ChatGptAutomationResult;
};

type GenerateResponse = {
  profiles?: GeneratedProfile[];
  fileName: string;
  pdfBase64: string;
  tailoredResumeText: string;
  chatGptPrompt: string;
  chatGptAutomation?: ChatGptAutomationResult;
};

const CHATGPT_URL = 'https://chatgpt.com/';

async function copyTextToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-1000px';
    textarea.style.left = '-1000px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();

    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    } finally {
      textarea.remove();
    }

    return copied;
  }
}

function downloadPdfFromBase64(base64: string, fileName: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function sleep(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function getProfilesFromResponse(data: GenerateResponse): GeneratedProfile[] {
  if (data.profiles?.length) return data.profiles;

  return [
    {
      profileFile: 'resume.txt',
      profileLabel: 'resume',
      fileName: data.fileName,
      pdfBase64: data.pdfBase64,
      tailoredResumeText: data.tailoredResumeText,
      chatGptPrompt: data.chatGptPrompt,
      chatGptAutomation: data.chatGptAutomation,
    },
  ];
}

export default function Home() {
  const [isGenerating, setIsGenerating] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [chatGptLinks, setChatGptLinks] = useState<Array<{ label: string; url: string }>>([]);
  const [chatGptPrompt, setChatGptPrompt] = useState('');
  const [promptWasCopied, setPromptWasCopied] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setIsGenerating(true);
    setStatus('Tailoring 3 profiles and preparing one ChatGPT prompt...');
    setError('');
    setChatGptLinks([]);
    setChatGptPrompt('');
    setPromptWasCopied(false);

    const chatWindow = window.open('about:blank', '_blank');
    if (chatWindow) {
      chatWindow.document.write('Preparing tailored resume text for ChatGPT...');
      chatWindow.document.close();
    }

    try {
      const formData = new FormData(event.currentTarget);
      formData.set('response_format', 'chatgpt_json');

      const response = await fetch('/api/generate-dynamic-resume-pdf', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        const responseContentType = response.headers.get('content-type') || '';
        const details = responseContentType.includes('application/json')
          ? await response.json()
          : { error: await response.text() };
        throw new Error(details.details || details.error || 'Failed to generate tailored resume.');
      }

      const data = (await response.json()) as GenerateResponse;
      const profiles = getProfilesFromResponse(data);

      for (let index = 0; index < profiles.length; index += 1) {
        const profile = profiles[index];
        downloadPdfFromBase64(profile.pdfBase64, profile.fileName);
        if (index < profiles.length - 1) await sleep(350);
      }

      const chatGptAutomation = data.chatGptAutomation;
      const links = [
        {
          label: 'ChatGPT',
          url: chatGptAutomation?.tabUrl || CHATGPT_URL,
        },
      ];

      if (chatGptAutomation?.ok) {
        if (chatWindow && !chatWindow.closed) chatWindow.close();
        setChatGptLinks(links);
        setStatus(`${profiles.length} PDFs downloaded. One ChatGPT chat opened with the job description and all 3 resumes.`);
        return;
      }

      setChatGptLinks(links);
      setChatGptPrompt(data.chatGptPrompt);
      const copied = await copyTextToClipboard(data.chatGptPrompt);
      setPromptWasCopied(copied);

      if (chatWindow) {
        chatWindow.location.href = CHATGPT_URL;
      }

      setStatus(
        copied
          ? `${profiles.length} PDFs downloaded. The combined ChatGPT prompt was copied for manual paste.`
          : `${profiles.length} PDFs downloaded. Copy the combined prompt below and paste it into ChatGPT.`,
      );
    } catch (caughtError) {
      if (chatWindow && !chatWindow.closed) chatWindow.close();
      setError(caughtError instanceof Error ? caughtError.message : 'Something went wrong.');
      setStatus('');
    } finally {
      setIsGenerating(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
      <div className="bg-white shadow-lg rounded-lg p-8 w-full max-w-xl font-mono">
        <h1 className="text-2xl font-bold mb-6 text-center text-gray-800">Dynamic Profile PDF Generator</h1>
        <form
          action="/api/generate-dynamic-resume-pdf"
          method="POST"
          encType="multipart/form-data"
          onSubmit={handleSubmit}
          className="space-y-6"
        >
          <div>
            <label className="block text-gray-700 font-medium mb-2">
              Job Description:
            </label>
            <textarea
              name="job_description"
              required
              rows={6}
              cols={60}
              className="w-full border border-gray-300 rounded-md p-2 focus:outline-none focus:ring-2 focus:ring-blue-400 resize-none"
            />
          </div>
          <div>
            <label className="block text-gray-700 font-medium mb-2">Company:</label>
            <input
              name="company"
              required
              className="w-full border border-gray-300 rounded-md p-2 focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </div>
          <div>
            <label className="block text-gray-700 font-medium mb-2">Role:</label>
            <input
              name="role"
              required
              className="w-full border border-gray-300 rounded-md p-2 focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </div>
          <button
            id="generate-pdf"
            type="submit"
            disabled={isGenerating}
            className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2 px-4 rounded-md shadow transition-colors duration-200"
          >
            {isGenerating ? 'Generating...' : 'Generate 3 PDFs'}
          </button>
        </form>
        {status && (
          <p className="mt-4 text-sm text-green-700" role="status">
            {status}
          </p>
        )}
        {error && (
          <p className="mt-4 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        {chatGptLinks.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-3">
            {chatGptLinks.map((link) => (
              <a
                key={`${link.label}-${link.url}`}
                href={link.url}
                target="_blank"
                rel="noreferrer"
                className="text-sm font-semibold text-blue-700 underline"
              >
                Open {link.label}
              </a>
            ))}
          </div>
        )}
        {chatGptPrompt && (
          <div className="mt-4 space-y-3">
            <button
              type="button"
              onClick={async () => {
                const copied = await copyTextToClipboard(chatGptPrompt);
                setPromptWasCopied(copied);
                setStatus(
                  copied
                    ? 'Combined prompt copied. Paste it into ChatGPT.'
                    : 'Could not copy automatically. Select the combined prompt text below and copy it.',
                );
              }}
              className="w-full border border-blue-600 text-blue-700 font-semibold py-2 px-4 rounded-md hover:bg-blue-50 transition-colors duration-200"
            >
              {promptWasCopied ? 'Copy combined prompt again' : 'Copy combined ChatGPT prompt'}
            </button>
            <textarea
              readOnly
              value={chatGptPrompt}
              rows={6}
              className="w-full border border-gray-300 rounded-md p-2 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </div>
        )}
      </div>
    </main>
  );
}
