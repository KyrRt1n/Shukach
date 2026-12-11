import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** Last-resort fallback so a render error shows a way out instead of a blank page. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="state-box" role="alert">
        <h2>Щось пішло не так</h2>
        <p>{this.state.error.message}</p>
        {/* drop the query: a broken shared link is the usual cause */}
        <button className="btn-primary" onClick={() => (location.href = location.pathname)}>
          Почати заново
        </button>
      </div>
    );
  }
}
