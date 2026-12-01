import React, { useRef, useState } from 'react';
import {
  makeStyles,
  tokens,
  Button,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
} from '@fluentui/react-components';
import { Person20Regular, Eye20Regular, EyeOff20Regular } from '@fluentui/react-icons';
import { useAuth } from './AuthContext';
import { userStorage } from './userStorage';
import { useNavigate } from 'react-router-dom';

/**
 * Windows 11 sign-in, two panels: an artwork panel on the left (abstract "bloom"
 * in the brand colour, like the Windows 11 wallpaper / lock screen) and the sign-in
 * form on the right. Win11 type ramp, Fluent Field + Input controls, 8px card radius
 * and a single accent button. The artwork panel hides on narrow windows, leaving
 * just the form card.
 */
const NARROW = '@media (max-width: 860px)';
const WIDE = '@media (min-width: 861px)';

const useStyles = makeStyles({
  page: {
    display: 'flex',
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent', // Mica / theme frame shows through
    padding: '24px',
    boxSizing: 'border-box',
    overflowY: 'auto',
  },
  card: {
    width: '100%',
    maxWidth: '960px',
    minHeight: '540px',
    margin: 'auto',
    display: 'flex',
    gap: '8px',
    padding: '8px',
    boxSizing: 'border-box',
    borderRadius: tokens.borderRadiusXLarge, // 8px — Win11 card / dialog
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow16,
    [NARROW]: {
      maxWidth: '440px',
      minHeight: 'auto',
      padding: 0,
    },
  },

  /* ── Artwork panel ── */
  art: {
    position: 'relative',
    flex: '1 1 50%',
    minWidth: 0,
    overflow: 'hidden',
    borderRadius: tokens.borderRadiusLarge, // 6px — nests inside the 8px card
    // Artwork base: a fixed deep tone (like a wallpaper photo) so the panel reads
    // the same in light and dark themes; the blooms on top use the brand tokens.
    backgroundColor: '#140A0D',
    color: tokens.colorNeutralForegroundOnBrand,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    padding: '28px 32px',
    boxSizing: 'border-box',
    [NARROW]: {
      display: 'none',
    },
  },
  artSvg: {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
  },
  artLayer: {
    position: 'relative',
    zIndex: 1,
  },
  artTop: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    fontWeight: tokens.fontWeightSemibold,
  },
  artCenter: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
    gap: '16px',
  },
  artName: {
    margin: 0,
    fontSize: tokens.fontSizeHero800, // 28px — Win11 "Title"
    lineHeight: tokens.lineHeightHero800,
    fontWeight: tokens.fontWeightSemibold,
  },
  artCaption: {
    margin: '4px 0 0',
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    opacity: 0.8,
  },
  artBottom: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  artStatus: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    padding: '6px 12px',
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
    border: '1px solid rgba(255, 255, 255, 0.14)',
  },
  artMuted: {
    opacity: 0.75,
  },

  /* App mark (rounded square with the initial) */
  mark: {
    flexShrink: 0,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorBrandBackground,
    color: tokens.colorNeutralForegroundOnBrand,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontWeight: tokens.fontWeightSemibold,
    lineHeight: 1,
    userSelect: 'none',
  },
  markSmall: {
    width: '24px',
    height: '24px',
    borderRadius: tokens.borderRadiusMedium,
    fontSize: tokens.fontSizeBase200,
  },
  markMedium: {
    width: '36px',
    height: '36px',
    fontSize: tokens.fontSizeBase400,
  },
  markLarge: {
    width: '72px',
    height: '72px',
    borderRadius: tokens.borderRadiusXLarge,
    fontSize: tokens.fontSizeHero800,
    boxShadow: tokens.shadow28,
  },

  /* ── Form panel ── */
  formPanel: {
    flex: '1 1 50%',
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '40px 48px',
    boxSizing: 'border-box',
    [NARROW]: {
      padding: '32px 28px 20px',
    },
  },
  formInner: {
    width: '100%',
    maxWidth: '340px',
    display: 'flex',
    flexDirection: 'column',
    gap: '24px',
    [NARROW]: {
      maxWidth: 'none',
    },
  },
  brandRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '10px',
  },
  brandText: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
  },
  brandName: {
    fontSize: tokens.fontSizeBase400, // 16px
    lineHeight: tokens.lineHeightBase400,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  brandCaption: {
    fontSize: tokens.fontSizeBase200, // Caption 12px
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground3,
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
    gap: '6px',
  },
  title: {
    margin: 0,
    fontSize: tokens.fontSizeHero800, // 28px — Win11 "Title"
    lineHeight: tokens.lineHeightHero800,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  subtitle: {
    margin: 0,
    fontSize: tokens.fontSizeBase300, // 14px — Body
    lineHeight: tokens.lineHeightBase300,
    color: tokens.colorNeutralForeground2,
  },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  passwordToggle: {
    width: '32px',
    height: '32px',
    marginRight: '-6px',
    padding: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    cursor: 'pointer',
    border: 'none',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: 'transparent',
    color: tokens.colorNeutralForeground3,
    ':hover': {
      backgroundColor: tokens.colorSubtleBackgroundHover,
      color: tokens.colorNeutralForeground2,
    },
    ':active': {
      backgroundColor: tokens.colorSubtleBackgroundPressed,
    },
    ':focus-visible': {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: '-2px',
    },
  },
  actions: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    marginTop: '8px',
  },

  /* Footer (narrow windows only; on wide windows the status sits on the artwork) */
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '8px',
    paddingTop: '16px',
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground3,
    [WIDE]: {
      display: 'none',
    },
  },
  status: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    color: tokens.colorNeutralForeground2,
  },
  statusDot: {
    width: '8px',
    height: '8px',
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorStatusSuccessForeground1,
    flexShrink: 0,
  },
  statusDotOnArt: {
    backgroundColor: tokens.colorPaletteLightGreenForeground3,
  },
});

/** Abstract Windows 11 style "bloom" artwork in the brand colour. */
function BloomArt({ className }: { className: string }): React.JSX.Element {
  const brand = { fill: tokens.colorBrandBackground };
  const brandHover = { fill: tokens.colorBrandBackgroundHover };
  const brandPressed = { fill: tokens.colorBrandBackgroundPressed };
  return (
    <svg className={className} viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        <filter id="login-bloom-soft" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="70" />
        </filter>
        <filter id="login-bloom-mid" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="28" />
        </filter>
        <linearGradient id="login-bloom-shade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#000" stopOpacity="0.35" />
          <stop offset="35%" stopColor="#000" stopOpacity="0" />
          <stop offset="70%" stopColor="#000" stopOpacity="0" />
          <stop offset="100%" stopColor="#000" stopOpacity="0.55" />
        </linearGradient>
      </defs>

      {/* Soft colour fields */}
      <circle cx="540" cy="90" r="250" style={brand} opacity="0.55" filter="url(#login-bloom-soft)" />
      <circle cx="40" cy="780" r="300" style={brandPressed} opacity="0.6" filter="url(#login-bloom-soft)" />

      {/* Bloom petals: overlapping ribbons, like the Windows 11 wallpaper */}
      <g filter="url(#login-bloom-mid)">
        <ellipse cx="330" cy="430" rx="250" ry="70" transform="rotate(-38 330 430)" style={brand} opacity="0.75" />
        <ellipse cx="300" cy="470" rx="230" ry="55" transform="rotate(-8 300 470)" style={brandHover} opacity="0.55" />
        <ellipse cx="320" cy="400" rx="210" ry="45" transform="rotate(-70 320 400)" style={brandPressed} opacity="0.7" />
      </g>

      {/* Crisp orbit lines */}
      <circle cx="640" cy="760" r="470" fill="none" stroke="#fff" strokeOpacity="0.12" strokeWidth="1.5" />
      <circle cx="-60" cy="40" r="330" fill="none" stroke="#fff" strokeOpacity="0.08" strokeWidth="1" />

      {/* Specks */}
      <g fill="#fff">
        <circle cx="110" cy="150" r="1.6" opacity="0.55" />
        <circle cx="190" cy="250" r="1.1" opacity="0.4" />
        <circle cx="470" cy="300" r="1.4" opacity="0.5" />
        <circle cx="520" cy="560" r="1.2" opacity="0.35" />
        <circle cx="90" cy="520" r="1.3" opacity="0.4" />
        <circle cx="400" cy="680" r="1.5" opacity="0.45" />
        <circle cx="260" cy="120" r="1" opacity="0.35" />
      </g>

      {/* Darken top and bottom so the text stays readable */}
      <rect x="0" y="0" width="600" height="800" fill="url(#login-bloom-shade)" />
    </svg>
  );
}

type InvalidField = 'username' | 'password' | null;

export function LoginView(): React.JSX.Element {
  const styles = useStyles();
  const { login } = useAuth();
  const navigate = useNavigate();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [invalidField, setInvalidField] = useState<InvalidField>(null);

  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const showError = (message: string, field: InvalidField) => {
    setErrorMsg(message);
    setInvalidField(field);
    if (field === 'username') usernameRef.current?.focus();
    if (field === 'password') passwordRef.current?.focus();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInvalidField(null);

    if (!username.trim()) {
      showError('Please enter your username / cashier ID', 'username');
      return;
    }

    if (!password) {
      showError('Please enter your password', 'password');
      return;
    }

    const result = await userStorage.verifyCredentials(username, password).catch((err: any) => ({
      success: false as const,
      user: undefined,
      error: err?.message || 'Could not check the password.',
    }));
    if (!result.success || !result.user) {
      showError(result.error || 'Invalid username or password', null);
      return;
    }

    login(result.user);

    // Route to user permission destination
    if (result.user.role === 'admin' || result.user.permissions.includes('pos_fastfood')) {
      navigate('/pos/fastfood');
    } else if (result.user.permissions.includes('pos_omnimart')) {
      navigate('/pos/omnimart');
    } else if (result.user.permissions.includes('kitchen')) {
      navigate('/kitchen');
    } else if (result.user.permissions.includes('catalog')) {
      navigate('/catalog');
    } else if (result.user.permissions.includes('inventory')) {
      navigate('/inventory');
    } else if (result.user.permissions.includes('khata')) {
      navigate('/khata');
    } else if (result.user.permissions.includes('expenses')) {
      navigate('/expenses');
    } else if (result.user.permissions.includes('reports')) {
      navigate('/reports');
    } else {
      navigate('/pos/fastfood');
    }
  };

  const fieldError = (field: Exclude<InvalidField, null>) =>
    invalidField === field ? errorMsg : undefined;
  // Credential errors (not tied to one field) are shown in a message bar above the form.
  const formError = errorMsg && invalidField === null ? errorMsg : '';

  return (
    <div className={styles.page}>
      <div className={styles.card}>
        {/* ── Artwork panel ── */}
        <aside className={styles.art}>
          <BloomArt className={styles.artSvg} />

          <div className={`${styles.artLayer} ${styles.artTop}`} aria-hidden>
            <div className={`${styles.mark} ${styles.markSmall}`}>O</div>
            Omnipos
          </div>

          <div className={`${styles.artLayer} ${styles.artCenter}`} aria-hidden>
            <div className={`${styles.mark} ${styles.markLarge}`}>O</div>
            <div>
              <p className={styles.artName}>Omnipos</p>
              <p className={styles.artCaption}>Restaurant &amp; retail POS and ERP</p>
            </div>
          </div>

          <div className={`${styles.artLayer} ${styles.artBottom}`}>
            <span className={styles.artStatus}>
              <span className={`${styles.statusDot} ${styles.statusDotOnArt}`} aria-hidden />
              Local SQLite engine live
            </span>
            <span className={styles.artMuted}>Works offline</span>
          </div>
        </aside>

        {/* ── Sign-in form ── */}
        <main className={styles.formPanel} aria-labelledby="login-title">
          <div className={styles.formInner}>
            <div className={styles.brandRow}>
              <div className={`${styles.mark} ${styles.markMedium}`} aria-hidden>
                O
              </div>
              <div className={styles.brandText}>
                <span className={styles.brandName}>Omnipos</span>
                <span className={styles.brandCaption}>Restaurant &amp; retail POS and ERP</span>
              </div>
            </div>

            <header className={styles.header}>
              <h1 id="login-title" className={styles.title}>
                Sign in
              </h1>
              <p className={styles.subtitle}>
                Use your username or staff ID to open the POS register, kitchen display and store back office.
              </p>
            </header>

            <form onSubmit={handleSubmit} className={styles.form} noValidate>
              {formError && (
                <MessageBar intent="error" role="alert">
                  <MessageBarBody>{formError}</MessageBarBody>
                </MessageBar>
              )}

              <Field
                label="Username or staff ID"
                required
                validationState={fieldError('username') ? 'error' : 'none'}
                validationMessage={fieldError('username')}
              >
                <Input
                  ref={usernameRef}
                  id="login-username"
                  size="large"
                  value={username}
                  onChange={(_, data) => {
                    setUsername(data.value);
                    if (invalidField === 'username') setInvalidField(null);
                  }}
                  placeholder="e.g. admin or cashier"
                  autoComplete="username"
                  autoFocus
                  contentAfter={<Person20Regular aria-hidden />}
                />
              </Field>

              <Field
                label="Password"
                required
                validationState={fieldError('password') ? 'error' : 'none'}
                validationMessage={fieldError('password')}
              >
                <Input
                  ref={passwordRef}
                  id="login-password"
                  size="large"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(_, data) => {
                    setPassword(data.value);
                    if (invalidField === 'password') setInvalidField(null);
                  }}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  contentAfter={
                    <button
                      type="button"
                      className={styles.passwordToggle}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      aria-pressed={showPassword}
                      // Keep focus (and the caret) in the password box while toggling.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      {showPassword ? <EyeOff20Regular /> : <Eye20Regular />}
                    </button>
                  }
                />
              </Field>

              <div className={styles.actions}>
                <Button type="submit" appearance="primary" size="large">
                  Sign in
                </Button>
              </div>
            </form>

            <footer className={styles.footer}>
              <span className={styles.status}>
                <span className={styles.statusDot} aria-hidden />
                Local SQLite engine live
              </span>
              <span>Works offline</span>
            </footer>
          </div>
        </main>
      </div>
    </div>
  );
}
