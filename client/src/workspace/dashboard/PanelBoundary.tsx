import { Component, type ReactNode } from "react";

/** One panel failing to render shows a reload button instead of blanking the dashboard. */
export class PanelBoundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.warn(`panel ${this.props.name} failed:`, error.message); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="dash-empty" role="alert">
        <strong>{this.props.name} could not be shown</strong>
        <span>{this.state.error.message.slice(0, 200)}</span>
        <button type="button" className="dash-secondary-btn" onClick={() => this.setState({ error: null })}>Reload panel</button>
      </div>
    );
  }
}
