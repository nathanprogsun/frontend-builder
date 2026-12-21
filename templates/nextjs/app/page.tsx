export default function Home() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-24 text-center">
      <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
        Your app starts here
      </h1>
      <p className="max-w-md text-base text-muted-foreground">
        Ask your coding agent to build the page, or edit app/page.tsx to get
        started.
      </p>
    </main>
  );
}
