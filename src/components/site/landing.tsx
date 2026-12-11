"use client";

import { useAuth } from "@/components/auth/provider";
import { LandingProvider, useLanding } from "./context";
import { Loader } from "./loader";
import { Nav } from "./nav";
import { Progress } from "./progress";
import { Hero } from "./hero";
import { Explore } from "./explore";
import { World } from "./world";
import { Film } from "./film";
import { Process } from "./process";
import { Compare } from "./compare";
import { Numbers } from "./numbers";
import { Gallery } from "./gallery";
import { Delivery } from "./delivery";
import { Contact } from "./contact";
import { Footer } from "./footer";

/** Landing page root. The tone probe lives in LandingProvider. */
export function Landing() {
  return (
    <LandingProvider>
      <Page />
    </LandingProvider>
  );
}

function Page() {
  const { user, openAuth, logout } = useAuth();
  const { ready } = useLanding();
  return (
    <div className="relative w-full overflow-x-clip bg-ink font-body text-paper selection:bg-signal selection:text-ink">
      <Loader />
      <Nav
        signedIn={Boolean(user)}
        onLogin={openAuth}
        onLogout={() => {
          void logout();
        }}
      />
      <Progress />
      <main aria-busy={!ready}>
        <World>
          <Hero />
          <Explore />
        </World>
        <Film />
        <Process />
        <Compare />
        <Numbers />
        <Gallery />
        <Delivery />
        <Contact />
      </main>
      <Footer />
    </div>
  );
}
