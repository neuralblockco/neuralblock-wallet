import { Component, type ErrorInfo, type ReactNode } from 'react';
import { tr } from '../../shared/i18n';

/**
 * Around every screen and drawer: an error while drawing shows a card with the error and "Reload this panel",
 * never a blank window. `resetKey` (the route) gives a fresh start when the person moves to another panel.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[panel]', error, info.componentStack);
  }

  override componentDidUpdate(prev: { resetKey?: string }): void {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <section className="content-card settings-card danger-zone panel-error" role="alert">
        <div className="card-heading"><div><p className="eyebrow">{tr('THIS PANEL')}</p><h2>{tr('Something went wrong')}</h2></div></div>
        <p className="notice notice-danger">{error.message || String(error)}</p>
        <div className="security-actions settings-actions">
          <button type="button" className="button primary" onClick={() => this.setState({ error: null })}>{tr('Reload this panel')}</button>
        </div>
      </section>
    );
  }
}
