import { useCallback, useEffect, useRef, useState } from 'react'
import TrainSearch from './components/TrainSearch'

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID
const API_GATEWAY_URL = import.meta.env.VITE_API_GATEWAY_URL || 'http://localhost:3000'

// 1. GoogleAuthButton: initializes Google Identity Services and sends idToken to backend
function GoogleAuthButton({ onSuccess, onError, onLoadingChange }) {
  const buttonContainerRef = useRef(null)

  // 2. Callback invoked by Google Identity Services with the credential (idToken)
  const handleGoogleResponse = useCallback(
    async (response) => {
      const idToken = response?.credential
      if (!idToken) {
        onError('Google did not return an ID token')
        return
      }

      onLoadingChange(true)
      onError('')

      try {
        // 3. Send idToken to API Gateway /api/users/auth/google with credentials so cookies are stored
        const res = await fetch(`${API_GATEWAY_URL}/api/users/auth/google`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ idToken }),
        })

        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          throw new Error(data.message || 'Google login failed')
        }

        // 4. Pass the logged-in user returned by backend to App state
        onSuccess(data.data)
      } catch (err) {
        onError(err.message || 'Something went wrong during Google login')
      } finally {
        onLoadingChange(false)
      }
    },
    [onSuccess, onError, onLoadingChange],
  )

  useEffect(() => {
    const container = buttonContainerRef.current
    if (!container || !GOOGLE_CLIENT_ID) return

    // 5. Initialize Google Identity Services with client ID and render the Google Sign-In button
    const initGoogleSignIn = () => {
      if (!window.google?.accounts?.id) return false

      container.innerHTML = ''
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: handleGoogleResponse,
      })

      window.google.accounts.id.renderButton(container, {
        theme: 'outline',
        size: 'large',
        text: 'signin_with',
        shape: 'rectangular',
        width: 280,
      })

      return true
    }

    // 6. Retry briefly if the async Google script in index.html is still loading
    if (initGoogleSignIn()) {
      return () => {
        container.innerHTML = ''
      }
    }

    const intervalId = window.setInterval(() => {
      if (initGoogleSignIn()) {
        window.clearInterval(intervalId)
      }
    }, 100)

    return () => {
      window.clearInterval(intervalId)
      container.innerHTML = ''
    }
  }, [handleGoogleResponse])

  if (!GOOGLE_CLIENT_ID) {
    return (
      <p style={{ color: '#dc2626', fontSize: '14px' }}>
        Set <code>VITE_GOOGLE_CLIENT_ID</code> in <code>.env</code> to enable Google Sign-In.
      </p>
    )
  }

  return <div ref={buttonContainerRef} style={{ display: 'flex', justifyContent: 'center' }} />
}

// 7. Main App UI: renders the Login with Google card, persists user, and logs it to console
function App() {
  const [user, setUser] = useState(() => {
    try {
      const savedUser = localStorage.getItem('user')
      const parsedUser = savedUser ? JSON.parse(savedUser) : null
      if (parsedUser) {
        console.log('Logged in user (from storage):', parsedUser)
      }
      return parsedUser
    } catch {
      return null
    }
  })
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSuccess = useCallback((loggedInUser) => {
    console.log('Logged in user:', loggedInUser)
    localStorage.setItem('user', JSON.stringify(loggedInUser))
    setUser(loggedInUser)
    setError('')
  }, [])

  const handleSignOut = useCallback(() => {
    localStorage.removeItem('user')
    setUser(null)
  }, [])

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'flex-start',
        gap: '24px',
        padding: '32px 24px',
      }}
    >
      <TrainSearch />

      <section
        style={{
          width: '100%',
          maxWidth: '400px',
          padding: '32px 28px',
          borderRadius: '12px',
          border: '1px solid var(--border, #e5e7eb)',
          boxShadow: 'var(--shadow, 0 4px 16px rgba(0,0,0,0.08))',
          background: 'var(--bg, #ffffff)',
        }}
      >
        <h2 style={{ marginBottom: '8px' }}>IRCTC User Service</h2>
        <p style={{ marginBottom: '24px', fontSize: '15px' }}>
          Sign in with your Google account to continue
        </p>

        {user ? (
          <div style={{ textAlign: 'left', fontSize: '14px', lineHeight: 1.6 }}>
            <p style={{ color: '#16a34a', fontWeight: 600, marginBottom: '8px' }}>
              Logged in successfully
            </p>
            <p>
              <strong>Name:</strong> {user.firstName} {user.lastName}
            </p>
            <p>
              <strong>Email:</strong> {user.email}
            </p>
            <button
              type="button"
              onClick={handleSignOut}
              style={{
                marginTop: '16px',
                padding: '8px 14px',
                borderRadius: '6px',
                border: '1px solid var(--border, #d1d5db)',
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
              }}
            >
              Sign out of view
            </button>
          </div>
        ) : (
          <>
            <GoogleAuthButton
              onSuccess={handleSuccess}
              onError={setError}
              onLoadingChange={setLoading}
            />
            {loading && (
              <p style={{ marginTop: '14px', fontSize: '14px' }}>Verifying with server...</p>
            )}
            {error && (
              <p style={{ marginTop: '14px', color: '#dc2626', fontSize: '14px' }}>{error}</p>
            )}
          </>
        )}
      </section>
    </main>
  )
}

export default App
