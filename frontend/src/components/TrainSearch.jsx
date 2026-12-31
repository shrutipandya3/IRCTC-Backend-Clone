import { useEffect, useRef, useState } from 'react'

const API_GATEWAY_URL = import.meta.env.VITE_API_GATEWAY_URL || 'http://localhost:3000'

const getTodayDateString = () => {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

// Reusable debounced station autocomplete input + dropdown (used for both From and To)
function StationAutocomplete({
  id,
  label,
  placeholder,
  value,
  selectedStation,
  onInputChange,
  onSelectStation,
}) {
  const [suggestions, setSuggestions] = useState([])
  const [isOpen, setIsOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [fetchError, setFetchError] = useState('')
  const containerRef = useRef(null)

  const trimmed = value.trim()
  const isSelectedMatch =
    Boolean(selectedStation) && trimmed === `${selectedStation.name} (${selectedStation.code})`
  const shouldFetch = Boolean(trimmed) && !isSelectedMatch

  // 1. Close dropdown when user clicks outside this field
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // 2. Debounced /autoComplete lookup (300ms delay + AbortController to ignore stale responses)
  useEffect(() => {
    if (!shouldFetch) return undefined

    const controller = new AbortController()
    const debounceTimer = window.setTimeout(async () => {
      setLoading(true)
      setFetchError('')
      try {
        const res = await fetch(
          `${API_GATEWAY_URL}/api/search/autoComplete?query=${encodeURIComponent(trimmed)}`,
          { signal: controller.signal },
        )
        const payload = await res.json().catch(() => ({}))
        if (!res.ok) {
          throw new Error(payload.message || 'Failed to load station suggestions')
        }
        setSuggestions(Array.isArray(payload.data) ? payload.data : [])
        setIsOpen(true)
      } catch (err) {
        if (err.name === 'AbortError') return
        setSuggestions([])
        setFetchError(err.message || 'Autocomplete failed')
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      }
    }, 300)

    return () => {
      window.clearTimeout(debounceTimer)
      controller.abort()
    }
  }, [trimmed, shouldFetch])

  const visibleSuggestions = shouldFetch ? suggestions : []
  const isLoading = shouldFetch && loading
  const visibleError = shouldFetch ? fetchError : ''

  return (
    <div ref={containerRef} style={{ position: 'relative', flex: '1 1 220px', textAlign: 'left' }}>
      <label
        htmlFor={id}
        style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}
      >
        {label}
      </label>
      <input
        id={id}
        type="text"
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={() => {
          if (visibleSuggestions.length > 0) setIsOpen(true)
        }}
        onChange={(e) => {
          const nextValue = e.target.value
          if (!nextValue.trim()) {
            setSuggestions([])
            setFetchError('')
            setIsOpen(false)
          }
          onInputChange(nextValue)
        }}
        style={{
          width: '100%',
          boxSizing: 'border-box',
          padding: '10px 12px',
          borderRadius: '8px',
          border: '1px solid var(--border, #d1d5db)',
          background: 'var(--bg, #ffffff)',
          color: 'inherit',
          fontSize: '14px',
        }}
      />

      {isLoading && (
        <span style={{ display: 'block', marginTop: '4px', fontSize: '12px', opacity: 0.75 }}>
          Searching stations...
        </span>
      )}
      {visibleError && (
        <span style={{ display: 'block', marginTop: '4px', fontSize: '12px', color: '#dc2626' }}>
          {visibleError}
        </span>
      )}

      {isOpen && visibleSuggestions.length > 0 && (
        <ul
          role="listbox"
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            right: 0,
            zIndex: 20,
            margin: 0,
            padding: '4px 0',
            listStyle: 'none',
            maxHeight: '220px',
            overflowY: 'auto',
            borderRadius: '8px',
            border: '1px solid var(--border, #d1d5db)',
            background: 'var(--bg, #ffffff)',
            boxShadow: 'var(--shadow, 0 8px 20px rgba(0,0,0,0.12))',
          }}
        >
          {visibleSuggestions.map((station) => (
            <li key={station.id}>
              <button
                type="button"
                onMouseDown={(e) => {
                  // Use mousedown so selection fires before blur/outside-click closes menu
                  e.preventDefault()
                  onSelectStation(station)
                  setSuggestions([])
                  setIsOpen(false)
                }}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: '8px 12px',
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                  fontSize: '14px',
                }}
              >
                <div style={{ fontWeight: 600 }}>
                  {station.name} ({station.code})
                </div>
                <div style={{ fontSize: '12px', opacity: 0.75 }}>
                  {station.city}
                  {station.state ? `, ${station.state}` : ''}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function TrainSearch() {
  const [fromInput, setFromInput] = useState('')
  const [toInput, setToInput] = useState('')
  const [fromStation, setFromStation] = useState(null)
  const [toStation, setToStation] = useState(null)
  const [date, setDate] = useState(getTodayDateString)

  const [trains, setTrains] = useState([])
  const [hasSearched, setHasSearched] = useState(false)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')

  const handleSwapStations = () => {
    setFromInput(toInput)
    setToInput(fromInput)
    setFromStation(toStation)
    setToStation(fromStation)
  }

  // 3. Submit search request to POST /api/search/train
  const handleSearch = async (e) => {
    e.preventDefault()
    setSearchError('')

    const fromQuery = fromStation?.code || fromInput.trim()
    const toQuery = toStation?.code || toInput.trim()

    if (!fromQuery || !toQuery || !date) {
      setSearchError('Please select or enter From station, To station, and Date.')
      return
    }
    if (fromQuery.toUpperCase() === toQuery.toUpperCase()) {
      setSearchError('From and To stations cannot be the same.')
      return
    }

    setSearching(true)
    try {
      const res = await fetch(`${API_GATEWAY_URL}/api/search/train`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: fromQuery, to: toQuery, date }),
      })

      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(payload.message || 'Failed to search trains')
      }

      setTrains(Array.isArray(payload.data) ? payload.data : [])
      setHasSearched(true)
    } catch (err) {
      setTrains([])
      setSearchError(err.message || 'Something went wrong while searching trains')
    } finally {
      setSearching(false)
    }
  }

  return (
    <section
      style={{
        width: '100%',
        maxWidth: '860px',
        padding: '28px',
        borderRadius: '12px',
        border: '1px solid var(--border, #e5e7eb)',
        boxShadow: 'var(--shadow, 0 4px 16px rgba(0,0,0,0.08))',
        background: 'var(--bg, #ffffff)',
        textAlign: 'left',
      }}
    >
      <h2 style={{ marginBottom: '6px' }}>Search Trains</h2>
      <p style={{ marginBottom: '20px', fontSize: '14px' }}>
        Pick origin and destination stations using autocomplete and choose a travel date
      </p>

      <form
        onSubmit={handleSearch}
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '12px',
          alignItems: 'flex-end',
        }}
      >
        <StationAutocomplete
          id="from-station"
          label="From"
          placeholder="Search origin station or code"
          value={fromInput}
          selectedStation={fromStation}
          onInputChange={(text) => {
            setFromInput(text)
            setFromStation(null)
          }}
          onSelectStation={(station) => {
            setFromStation(station)
            setFromInput(`${station.name} (${station.code})`)
          }}
        />

        <button
          type="button"
          title="Swap stations"
          onClick={handleSwapStations}
          style={{
            padding: '10px 12px',
            borderRadius: '8px',
            border: '1px solid var(--border, #d1d5db)',
            background: 'transparent',
            color: 'inherit',
            cursor: 'pointer',
            fontSize: '14px',
            height: '40px',
          }}
        >
          ⇄
        </button>

        <StationAutocomplete
          id="to-station"
          label="To"
          placeholder="Search destination station or code"
          value={toInput}
          selectedStation={toStation}
          onInputChange={(text) => {
            setToInput(text)
            setToStation(null)
          }}
          onSelectStation={(station) => {
            setToStation(station)
            setToInput(`${station.name} (${station.code})`)
          }}
        />

        <div style={{ flex: '0 1 170px' }}>
          <label
            htmlFor="travel-date"
            style={{ display: 'block', fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}
          >
            Date
          </label>
          <input
            id="travel-date"
            type="date"
            value={date}
            min={getTodayDateString()}
            onChange={(e) => setDate(e.target.value)}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '9px 12px',
              borderRadius: '8px',
              border: '1px solid var(--border, #d1d5db)',
              background: 'var(--bg, #ffffff)',
              color: 'inherit',
              fontSize: '14px',
            }}
          />
        </div>

        <button
          type="submit"
          disabled={searching}
          style={{
            padding: '10px 20px',
            borderRadius: '8px',
            border: 'none',
            background: 'var(--accent, #aa3bff)',
            color: '#ffffff',
            fontWeight: 600,
            fontSize: '14px',
            cursor: searching ? 'not-allowed' : 'pointer',
            opacity: searching ? 0.7 : 1,
            height: '40px',
          }}
        >
          {searching ? 'Searching...' : 'Search'}
        </button>
      </form>

      {searchError && (
        <p style={{ marginTop: '14px', color: '#dc2626', fontSize: '14px' }}>{searchError}</p>
      )}

      {hasSearched && !searching && !searchError && (
        <div style={{ marginTop: '24px' }}>
          {trains.length === 0 ? (
            <p style={{ fontSize: '14px' }}>No trains found for this route and date.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <p style={{ fontSize: '13px', fontWeight: 600 }}>
                Found {trains.length} {trains.length === 1 ? 'train' : 'trains'}
              </p>
              {trains.map((train) => (
                <article
                  key={train.id}
                  style={{
                    padding: '16px',
                    borderRadius: '10px',
                    border: '1px solid var(--border, #e5e7eb)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '8px',
                      alignItems: 'center',
                    }}
                  >
                    <div>
                      <strong style={{ fontSize: '16px' }}>
                        {train.trainNumber} - {train.trainName}
                      </strong>
                      <span
                        style={{
                          marginLeft: '10px',
                          fontSize: '12px',
                          padding: '2px 8px',
                          borderRadius: '999px',
                          background: 'var(--accent-bg, rgba(170,59,255,0.1))',
                          color: 'var(--accent, #aa3bff)',
                        }}
                      >
                        {train.coachName}
                      </span>
                    </div>
                    <span style={{ fontSize: '13px' }}>
                      Total Seats: <strong>{train.seatSummary?.total ?? train.totalSeats}</strong>
                    </span>
                  </div>

                  {train.fromStop && train.toStop && (
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '12px',
                        fontSize: '14px',
                      }}
                    >
                      <div>
                        <strong>{train.fromStop.stationCode}</strong> ({train.fromStop.stationName})
                        {train.fromStop.departureTime && ` • Dep ${train.fromStop.departureTime}`}
                      </div>
                      <div>→</div>
                      <div>
                        <strong>{train.toStop.stationCode}</strong> ({train.toStop.stationName})
                        {train.toStop.arrivalTime && ` • Arr ${train.toStop.arrivalTime}`}
                      </div>
                    </div>
                  )}

                  {train.seatSummary && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', fontSize: '12px' }}>
                      <span>LOWER: {train.seatSummary.LOWER ?? 0}</span>
                      <span>MIDDLE: {train.seatSummary.MIDDLE ?? 0}</span>
                      <span>UPPER: {train.seatSummary.UPPER ?? 0}</span>
                      <span>SIDE_LOWER: {train.seatSummary.SIDE_LOWER ?? 0}</span>
                      <span>SIDE_UPPER: {train.seatSummary.SIDE_UPPER ?? 0}</span>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export default TrainSearch
