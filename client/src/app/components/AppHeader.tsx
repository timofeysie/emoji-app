import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, MessageSquare, X } from 'lucide-react';
import { AuthBar } from '../auth/AuthBar';
import { useAuthStore } from '../auth/auth.store';
import { isSignedIn } from '../auth/sign-in-access';
import { Button } from '../shared/button';
import { cn } from '../shared/utils';
import {
  NavigationMenu,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  navigationMenuTriggerStyle,
} from '../shared/navigation-menu';

/** `signedIn`: hidden from guests. Profile holds "Practise as", so it's signed-in only too. */
const NAV_LINKS = [
  { to: '/yalla', label: 'YALLA', signedIn: true },
  { to: '/games', label: 'Games', signedIn: false },
  { to: '/players', label: 'Players', signedIn: true },
  { to: '/badges', label: 'Badges', signedIn: true },
  { to: '/land-grab', label: 'LandGrab', signedIn: true },
  { to: '/lights', label: 'Lights', signedIn: false },
  { to: '/profile', label: 'Profile', signedIn: true },
] as const;

function viewTitleForPathname(pathname: string): string {
  if (pathname === '/') return 'Dashboard';
  if (pathname === '/games') return 'Games';
  if (/^\/games\/[^/]+\/play$/.test(pathname)) return 'Student Game';
  if (pathname.startsWith('/games/')) return 'Game';
  if (pathname === '/players') return 'Players';
  if (pathname.startsWith('/players/')) return 'Player';
  if (pathname === '/badges') return 'Badges';
  if (pathname === '/land-grab' || pathname.startsWith('/land-grab/')) return 'LandGrab';
  if (pathname === '/lights') return 'Lights';
  if (pathname === '/scenes') return 'Scenes';
  if (pathname === '/scheduled-scenes') return 'Scheduled Scenes';
  if (pathname === '/profile') return 'User Profile';
  if (pathname === '/yalla' || pathname.startsWith('/yalla/')) return 'YALLA';
  return 'Emoji App';
}

type AppHeaderProps = {
  chatOpen: boolean;
  onToggleChat: () => void;
};

export function AppHeader({ chatOpen, onToggleChat }: AppHeaderProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const location = useLocation();
  const accessToken = useAuthStore((s) => s.accessToken);
  const viewTitle = viewTitleForPathname(location.pathname);
  const signedIn = isSignedIn(accessToken);
  const visibleNavLinks = NAV_LINKS.filter((link) => signedIn || !link.signedIn);

  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!mobileNavOpen) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileNavOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  useEffect(() => {
    if (mobileNavOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [mobileNavOpen]);

  return (
    <>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b py-2 px-2">
        <p className="min-w-0 truncate text-xl font-bold">
          <span className="font-semibold">Emoji App</span>
          <span
            className="ml-1.5 align-baseline text-[0.65rem] font-normal leading-none text-muted-foreground tabular-nums"
            title={`App version ${__APP_VERSION__}`}
          >
            v{__APP_VERSION__}
          </span>
        </p>

        <p className="min-w-0 truncate text-center text-xl font-bold">{viewTitle}</p>

        <div className="flex min-w-0 items-center justify-end gap-2">
          <nav className="hidden min-w-0 lg:flex" aria-label="Main">
            <NavigationMenu>
              <NavigationMenuList>
                {visibleNavLinks.map(({ to, label }) => (
                  <NavigationMenuItem key={to}>
                    <NavigationMenuLink asChild>
                      <Link to={to} className={navigationMenuTriggerStyle()}>
                        {label}
                      </Link>
                    </NavigationMenuLink>
                  </NavigationMenuItem>
                ))}
              </NavigationMenuList>
            </NavigationMenu>
          </nav>

          <div className="flex shrink-0 items-center gap-1">
            <div className="hidden lg:block">
              <AuthBar />
            </div>
            {signedIn && (
              <Button
                type="button"
                variant={chatOpen ? 'secondary' : 'ghost'}
                size="icon"
                aria-pressed={chatOpen}
                aria-label={chatOpen ? 'Hide chat' : 'Show chat'}
                title={chatOpen ? 'Hide chat' : 'Show chat'}
                onClick={onToggleChat}
              >
                <MessageSquare aria-hidden />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="lg:hidden"
              aria-expanded={mobileNavOpen}
              aria-controls="mobile-nav-panel"
              aria-label={mobileNavOpen ? 'Close navigation menu' : 'Open navigation menu'}
              onClick={() => setMobileNavOpen((open) => !open)}
            >
              {mobileNavOpen ? (
                <X className="h-5 w-5" aria-hidden />
              ) : (
                <Menu className="h-5 w-5" aria-hidden />
              )}
            </Button>
          </div>
        </div>
      </div>

      <>
        <button
          type="button"
          className={cn(
            'fixed inset-0 z-40 bg-black/50 transition-opacity duration-300 lg:hidden',
            mobileNavOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
          aria-label="Close menu"
          aria-hidden={!mobileNavOpen}
          tabIndex={mobileNavOpen ? 0 : -1}
          onClick={() => setMobileNavOpen(false)}
        />
        <div
          id="mobile-nav-panel"
          className={cn(
            'fixed inset-y-0 right-0 z-50 flex h-full w-[min(100vw,18rem)] flex-col border-l bg-background shadow-lg transition-transform duration-300 ease-out lg:hidden',
            mobileNavOpen ? 'translate-x-0' : 'translate-x-full',
          )}
          role="dialog"
          aria-modal="true"
          aria-hidden={!mobileNavOpen}
          aria-label="Navigation"
        >
          <div className="flex shrink-0 items-center justify-between border-b px-4 py-3">
            <span className="text-sm font-semibold">Menu</span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close menu"
              onClick={() => setMobileNavOpen(false)}
            >
              <X className="h-5 w-5" />
            </Button>
          </div>
          <nav
            className="min-h-0 flex-1 overflow-y-auto p-2"
            aria-label="Main"
          >
            {visibleNavLinks.map(({ to, label }) => (
              <Link
                key={to}
                to={to}
                className={cn(
                  'block rounded-md px-3 py-2.5 text-sm font-medium',
                  'hover:bg-accent hover:text-accent-foreground',
                  (location.pathname === to || location.pathname.startsWith(`${to}/`)) &&
                    'bg-accent text-accent-foreground',
                )}
                onClick={() => setMobileNavOpen(false)}
              >
                {label}
              </Link>
            ))}
          </nav>
          <div className="shrink-0 border-t p-3">
            <AuthBar />
          </div>
        </div>
      </>
    </>
  );
}
