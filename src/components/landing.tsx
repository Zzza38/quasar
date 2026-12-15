'use client';

import { useEffect, useRef, useState } from 'react';
import { signIn } from 'next-auth/react';
import { GoogleLogo } from './google-logo';
import { EmailSignup } from './email-signup';
import { Wifi, WifiOff } from 'lucide-react';
import { Checkbox } from './ui/checkbox';
import { useSampleDay, ScheduleDemo } from './landing-schedule';
import './landing.css';
import { Callout } from './primitives';

import { useLightAppearance } from '@/lib/theme';
import { signInErrorMessage, signInReturnPath, type SignInReturn } from '@/lib/sign-in';

export { signInErrorMessage, signInReturnPath };

function signInWithGoogle(callbackPath: string) {
  void signIn('google', { callbackUrl: callbackPath });
}

/**
 * Reads NextAuth's parameters from the address once: the sign-in failure to explain and the page the failed
 * sign-in was headed for. Then drops them so a reload does not repeat the message.
 */
function useSignInReturn(provided?: SignInReturn): SignInReturn {
  // The server-rendered page passes its reading of the address, so the HTML and its hydration agree; a page that
  // reaches this component only in the browser (a lost session, the offline shell) reads the address itself.
  const [state] = useState<SignInReturn>(() => {
    if (provided) return provided;
    if (typeof window === 'undefined') return { error: null, callbackPath: '/' };
    const params = new URLSearchParams(window.location.search);
    return {
      error: signInErrorMessage(params.get('error')),
      callbackPath: signInReturnPath(params.get('callbackUrl'), window.location.origin),
    };
  });
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('error') && !params.has('callbackUrl')) return;
    params.delete('error');
    params.delete('callbackUrl');
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
    );
  }, []);
  return state;
}

function scrollToDemo(event: React.MouseEvent<HTMLAnchorElement>) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const demo = document.getElementById('demo');
  if (!demo) return;
  event.preventDefault();
  demo.focus({ preventScroll: true });
  demo.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  if (location.hash !== '#demo') history.pushState(null, '', '#demo');
}

function HomeworkDemo() {
  const [online, setOnline] = useState(false);
  const [tasks, setTasks] = useState([false, false, false]);
  const [saved, setSaved] = useState(tasks);
  const pending = tasks.filter((checked, i) => checked !== saved[i]).length;
  useEffect(() => {
    if (!online || !pending) return;
    const timer = setTimeout(() => setSaved(tasks), 950);
    return () => clearTimeout(timer);
  }, [online, tasks, pending]);
  return (
    <section className="paper">
      <div>
        <div className="kicker">On the bus home</div>
        <h2>
          Homework
          <br />
          with <i>no signal.</i>
        </h2>
        <p className="intro">
          Check off a task while you're offline. Tap the Wi-Fi icon to reconnect and see how Quasar syncs your changes.
        </p>
      </div>
      <div className="pad">
        <div className="row">
          <strong>Due tomorrow</strong>
          <button
            className="network"
            role="switch"
            aria-checked={online}
            aria-label="Wi-Fi"
            title={online ? 'Turn Wi-Fi off' : 'Turn Wi-Fi on'}
            onClick={() => setOnline(!online)}
          >
            {online ? <Wifi /> : <WifiOff />}
          </button>
        </div>
        {['Finish Biology lab report', 'Read chapter 6', 'Graph two equations'].map((task, i) => (
          <label key={task} className="task">
            <Checkbox
              checked={tasks[i]}
              onCheckedChange={(value) => setTasks(tasks.map((v, j) => (i === j ? value === true : v)))}
            />
            <span>{task}</span>
          </label>
        ))}
        <p id="sync" aria-live="polite">
          {online
            ? pending
              ? 'Syncing…'
              : 'All changes saved'
            : pending
              ? `${pending} ${pending === 1 ? 'change' : 'changes'} waiting for a connection`
              : 'Offline · Saved on this device'}
        </p>
      </div>
    </section>
  );
}

export function Welcome({ message, signInReturn }: { message?: string; signInReturn?: SignInReturn }) {
  const { error: signInError, callbackPath } = useSignInReturn(signInReturn);
  const continueWithGoogle = () => signInWithGoogle(callbackPath);
  useLightAppearance();

  const day = useSampleDay();
  const hero = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = hero.current!;
    const sample = root.querySelector<HTMLElement>('.sample')!;
    const copy = root.querySelector<HTMLElement>('.copy > p')!;
    const position = () => {
      const box = sample.getBoundingClientRect(),
        canvas = root.getBoundingClientRect();
      const stacked = matchMedia('(max-width:760px)').matches;
      const radius = stacked ? Math.min(66, canvas.width * 0.15) : Math.min(126, canvas.width * 0.067);
      const x = stacked ? canvas.width - radius - 18 : box.left - canvas.left - radius - 18;
      copy.style.maxWidth = stacked
        ? ''
        : Math.min(465, Math.max(275, x - radius - copy.getBoundingClientRect().left + canvas.left - 16)) + 'px';
      const title = root.querySelector('h1')!.getBoundingClientRect();
      const y = stacked ? box.top - canvas.top + 12 : canvas.height * 0.54;
      root.style.setProperty('--sun-x', x + 'px');
      root.style.setProperty('--sun-y', y + 'px');
      root.style.setProperty('--sun-r', radius + 'px');
      root.style.setProperty('--birds-x', (title.right + box.left) / 2 - canvas.left + 'px');
      root.style.setProperty(
        '--birds-y',
        Math.max(
          86,
          Math.min(
            canvas.height * 0.16,
            Math.min(title.top, box.top) - canvas.top - 40 - 38 * Math.min(1.08, canvas.width / 1600),
          ),
        ) + 'px',
      );
    };
    const observer = new ResizeObserver(position);
    observer.observe(root);
    observer.observe(sample);
    observer.observe(copy);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="first-light">
      <header>
        <a href="/" aria-label="Quasar home" className="brand">
          <svg width="34" height="34" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
            <rect width="64" height="64" rx="14" fill="currentColor" />
            <g fill="none" stroke="#fff" strokeWidth="7.5">
              <circle cx="30.5" cy="30.5" r="16.5" />
              <path d="M40 40 L49.5 49.5" />
            </g>
            <circle cx="49.5" cy="49.5" r="3.75" fill="#fff" />
            <path
              d="M30.5 20 C31.6 27.2 33.8 29.4 41 30.5 C33.8 31.6 31.6 33.8 30.5 41 C29.4 33.8 27.2 31.6 20 30.5 C27.2 29.4 29.4 27.2 30.5 20 Z"
              fill="#fff"
            />
          </svg>
          Quasar
        </a>
        <nav>
          <a href="#demo" onClick={scrollToDemo}>
            Try the demo
          </a>
          <button className="cta" onClick={continueWithGoogle}>
            Sign in
          </button>
        </nav>
      </header>

      <main>
        <section className="sunrise" ref={hero}>
          <svg className="birds" viewBox="700 165 130 90" aria-hidden="true">
            <path
              d="M748 208q10-2 17 7 1-9 13-12m-72 38q11-3 16 6 4-10 14-11m63-58q9-2 13 5 3-7 10-8"
              fill="none"
              stroke="#625678"
              strokeWidth="2.7"
            />
          </svg>
          <div className="copy">
            <h1>
              Good morning,
              <br />
              <i>day four.</i>
            </h1>
            <p>
              Quasar shows you which class is next, how long you've got, and what's due. Even when yesterday's snow day
              moved the whole rotation.
            </p>
            {(signInError || message) && (
              <Callout tone="warning" icon="info" role="status" className="mb-5 max-w-md">
                {signInError || message}
              </Callout>
            )}
            <button className="cta" onClick={continueWithGoogle}>
              <GoogleLogo />
              Continue with Google · Free*
            </button>
            <EmailSignup callbackPath={callbackPath} />
            <p className="fine">* Quasar is free to use. Some optional AI features may not be.</p>
          </div>

          <div className="sample">
            <div className="row">
              <strong>
                {day.closed ? 'No school today' : day.finished ? 'School’s out' : day.tomorrow ? 'Wednesday' : 'Today'}
              </strong>
            </div>
            {day.card}
          </div>
        </section>
        <ScheduleDemo day={day} />
        <HomeworkDemo />
        <section className="detail">
          <div>
            <h2>
              Before the <br />
              first <i>bell.</i>
            </h2>
            <button className="cta" onClick={continueWithGoogle}>
              Get started
            </button>
          </div>
          <div className="questions">
            <details open>
              <summary>How do I add my schedule?</summary>
              <p>
                Sign in with Google or email and find your school. Pick its bell schedule, then add your classes by hand or scan
                a photo of your timetable and review the results.
              </p>
            </details>
            <details>
              <summary>What if my school isn't listed?</summary>
              <p>
                You can set up a private schedule or add your school's bell times and rotation so classmates can use
                them too.
              </p>
            </details>
            <details>
              <summary>What happens after a snow day?</summary>
              <p>
                Mark the closure and Quasar follows your school's rotation rules. In this demo, the school pauses its
                rotation. Tuesday's day 4 moves to Wednesday. A school that skips day 4 would resume on day 5.
              </p>
            </details>
            <details>
              <summary>My lunch changes by class. Will that work?</summary>
              <p>
                Yes. Choose the lunch wave for each class. You'll see when to head to the cafeteria and when class
                resumes.
              </p>
            </details>
            <details>
              <summary>Can I import homework?</summary>
              <p>
                Paste your school portal's calendar feed link into Connected calendars. Quasar brings upcoming
                assignments into your task list and refreshes the feed automatically.
              </p>
            </details>
            <details>
              <summary>What works without Wi-Fi?</summary>
              <p>
                Once you've loaded your schedule, you can check it and edit tasks offline. Your changes sync when you
                reconnect. Chat needs a connection.
              </p>
            </details>
            <details>
              <summary>Who can see my classes?</summary>
              <p>You choose which friends can see your classes. You can stop sharing with any friend at any time.</p>
            </details>
            <details>
              <summary>Is Quasar free?</summary>
              <p>Quasar is free to use. Some optional AI features may not be. There are no ads.</p>
            </details>
          </div>
        </section>
      </main>
      <footer>
        <span>
          © 2026 Quasar · Made by Zion A, a student, for students · <a href="https://ziona.dev">ziona.dev</a>
        </span>
        <span>
          Your schedule stays on your account. · <a href="https://github.com/Zzza38/quasar">Source on GitHub</a>
        </span>
      </footer>
    </div>
  );
}
