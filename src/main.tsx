import { createRoot } from 'react-dom/client'
import { Component, type ReactNode } from 'react'
import App from './ui/App'

class ErrorBoundary extends Component<{ children: ReactNode }, { message?: string }> {
  state: { message?: string } = {}
  static getDerivedStateFromError(e: Error) {
    return { message: e.message }
  }
  render() {
    return this.state.message ? (
      <div className="failure">
        <h1>帧渡工作台遇到问题</h1>
        <p>{this.state.message}</p>
        <button onClick={() => location.reload()}>重新启动</button>
      </div>
    ) : (
      this.props.children
    )
  }
}
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
)
