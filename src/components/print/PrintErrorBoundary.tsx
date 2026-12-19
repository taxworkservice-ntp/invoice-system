import React from "react";

interface PrintErrorBoundaryProps {
  children: React.ReactNode;
  onError: (error: Error) => void;
  /**
   * Optional value that resets the boundary when it changes. The live DN
   * preview updates from live form state, so a failed render must recover
   * once the officer edits the inputs.
   */
  resetKey?: unknown;
}

interface PrintErrorBoundaryState {
  hasError: boolean;
}

export class PrintErrorBoundary extends React.Component<PrintErrorBoundaryProps, PrintErrorBoundaryState> {
  state: PrintErrorBoundaryState = {
    hasError: false,
  };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    this.props.onError(error);
  }

  componentDidUpdate(previousProps: PrintErrorBoundaryProps) {
    if (this.state.hasError && previousProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return null;
    }

    return this.props.children;
  }
}
