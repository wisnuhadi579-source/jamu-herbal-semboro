import React from "react";

type ErrorBoundaryProps = {
  children: React.ReactNode;
};

type ErrorBoundaryState = {
  hasError: boolean;
  errorMessage: string;
};

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: ""
    };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : "Terjadi kesalahan saat menampilkan aplikasi."
    };
  }

  componentDidCatch(error: unknown) {
    console.error("App ErrorBoundary caught runtime error:", error);
  }

  handleReset = () => {
    this.setState({ hasError: false, errorMessage: "" });
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            minHeight: "100vh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "24px",
            backgroundColor: "#f7f9f6",
            color: "#1e2b22",
            fontFamily: '"DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
          }}
        >
          <div
            style={{
              maxWidth: 460,
              width: "100%",
              background: "#ffffff",
              border: "1px solid #e4eae2",
              borderRadius: 14,
              padding: "24px",
              boxShadow: "0 4px 20px rgba(23, 40, 27, 0.06)"
            }}
          >
            <p
              style={{
                margin: "0 0 6px",
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: "1.1px",
                color: "#274c35"
              }}
            >
              JAMU HERBAL SEMBORO
            </p>
            <h1 style={{ margin: "0 0 10px", fontSize: 19, fontWeight: 700, color: "#1d2b21" }}>
              Terjadi Gangguan Tampilan
            </h1>
            <p style={{ margin: "0 0 16px", fontSize: 13, lineHeight: 1.55, color: "#576559" }}>
              Aplikasi mengalami kesalahan tak terduga saat memproses tampilan. Data Anda di database Supabase tetap aman.
            </p>
            {this.state.errorMessage && (
              <div
                style={{
                  marginBottom: 16,
                  padding: "10px 12px",
                  borderRadius: 8,
                  background: "#fef0ee",
                  border: "1px solid #f9d1cb",
                  color: "#a03c31",
                  fontSize: 12,
                  wordBreak: "break-word"
                }}
              >
                {this.state.errorMessage}
              </div>
            )}
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={this.handleReset}
                style={{
                  padding: "9px 14px",
                  borderRadius: 8,
                  border: "1px solid #dce4da",
                  background: "#ffffff",
                  color: "#253628",
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: "pointer"
                }}
              >
                Coba Lagi
              </button>
              <button
                type="button"
                onClick={this.handleReload}
                style={{
                  padding: "9px 16px",
                  borderRadius: 8,
                  border: "1px solid #274c35",
                  background: "#274c35",
                  color: "#ffffff",
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: "pointer"
                }}
              >
                Muat Ulang Halaman
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
