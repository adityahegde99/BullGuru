import Head from 'next/head';

export default function App({ Component, pageProps }) {
  return (
    <>
      <Head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta
          name="description"
          content="BullGuru — AI bullpen coaching powered by MLB Statcast pitch outcomes"
        />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;600&family=Manrope:wght@400;600;700;800&display=swap"
          rel="stylesheet"
        />
      </Head>
      <Component {...pageProps} />
      <style jsx global>{`
        :root {
          --bg: #07111f;
          --bg-2: #0d1b2e;
          --panel: rgba(16, 30, 51, 0.92);
          --panel-solid: #102033;
          --line: rgba(148, 183, 214, 0.22);
          --text: #edf4ff;
          --muted: #9db2c7;
          --accent: #3dff9a;
          --accent-2: #ffc857;
          --danger: #ff6b6b;
          --strike: #2f9e6b;
          --ball: #b84b4b;
          --shadow: 0 18px 50px rgba(0, 0, 0, 0.35);
          --radius: 18px;
        }

        * {
          box-sizing: border-box;
        }

        html,
        body {
          margin: 0;
          padding: 0;
          min-height: 100%;
          background:
            radial-gradient(1200px 600px at 10% -10%, rgba(61, 255, 154, 0.12), transparent 50%),
            radial-gradient(900px 500px at 90% 0%, rgba(255, 200, 87, 0.1), transparent 45%),
            linear-gradient(180deg, #07111f 0%, #0a1628 100%);
          color: var(--text);
          font-family: Manrope, system-ui, -apple-system, Segoe UI, sans-serif;
        }

        button,
        select,
        input {
          font: inherit;
        }
      `}</style>
    </>
  );
}
