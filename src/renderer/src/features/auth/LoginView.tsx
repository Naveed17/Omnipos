import React, { useRef, useState } from 'react';
import {
  makeStyles,
  tokens,
  Button,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Tooltip,
} from '@fluentui/react-components';
import { Person20Regular, Eye20Regular, EyeOff20Regular } from '@fluentui/react-icons';
import { useAuth } from './AuthContext';
import { userStorage } from './userStorage';
import { useNavigate } from 'react-router-dom';

/**
 * Windows 11 sign-in: one neutral card on the Mica backdrop (like the Microsoft
 * account / Settings sign-in), Win11 type ramp, Fluent Field + Input controls and a
 * single accent button. The brand colour only appears on the app mark and the
 * primary button.
 */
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
    maxWidth: '440px',
    margin: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '24px',
    padding: '40px 40px 24px',
    boxSizing: 'border-box',
    borderRadius: tokens.borderRadiusXLarge, // 8px — Win11 card / dialog
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow16,
    '@media (max-width: 520px)': {
      padding: '28px 24px 20px',
    },
  },

  /* App identity */
  brandRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
  },
  appMark: {
    width: '40px',
    height: '40px',
    flexShrink: 0,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorBrandBackground,
    color: tokens.colorNeutralForegroundOnBrand,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: tokens.fontSizeBase500, // 20px
    fontWeight: tokens.fontWeightSemibold,
    lineHeight: 1,
    userSelect: 'none',
  },
  brandText: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
  },
  brandName: {
    fontSize: tokens.fontSizeBase300, // Body Strong 14px
    lineHeight: tokens.lineHeightBase300,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  brandCaption: {
    fontSize: tokens.fontSizeBase200, // Caption 12px
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground3,
  },

  /* Heading */
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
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

  /* Form */
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
  },
  actions: {
    display: 'flex',
    gap: '8px',
    marginTop: '8px',
    '@media (max-width: 400px)': {
      flexDirection: 'column',
    },
  },
  actionButton: {
    flex: 1,
  },

  /* Footer */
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
});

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

  const handleSubmit = (e: React.FormEvent) => {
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

    const result = userStorage.verifyCredentials(username, password);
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

  const fillAdminCredentials = () => {
    setUsername('admin');
    setPassword('admin123');
    setErrorMsg('');
    setInvalidField(null);
  };

  const fieldError = (field: Exclude<InvalidField, null>) =>
    invalidField === field ? errorMsg : undefined;
  // Credential errors (not tied to one field) are shown in a message bar above the form.
  const formError = errorMsg && invalidField === null ? errorMsg : '';

  return (
    <div className={styles.page}>
      <main className={styles.card} aria-labelledby="login-title">
        <div className={styles.brandRow}>
          <div className={styles.appMark} aria-hidden>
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
                <Tooltip content={showPassword ? 'Hide password' : 'Show password'} relationship="label">
                  <Button
                    type="button"
                    appearance="transparent"
                    size="small"
                    aria-pressed={showPassword}
                    icon={showPassword ? <EyeOff20Regular /> : <Eye20Regular />}
                    onClick={() => setShowPassword((v) => !v)}
                  />
                </Tooltip>
              }
            />
          </Field>

          <div className={styles.actions}>
            <Button type="submit" appearance="primary" size="large" className={styles.actionButton}>
              Sign in
            </Button>
            <Button
              type="button"
              appearance="secondary"
              size="large"
              onClick={fillAdminCredentials}
              className={styles.actionButton}
            >
              Quick admin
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
      </main>
    </div>
  );
}
