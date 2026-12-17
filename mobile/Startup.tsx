import { Component, type ReactNode } from 'react';
import { StatusBar, Text, View } from 'react-native';

// Load the schedule only after Expo has registered the root. This lets the
// preview report module initialization errors as well as render failures.
function Today() {
  const App = (require('./App') as typeof import('./App')).default;
  return <App />;
}

export default class Startup extends Component {
  state: { failure: string | null } = { failure: null };

  static getDerivedStateFromError(error: unknown) {
    return { failure: error instanceof Error ? error.message : String(error) };
  }

  render(): ReactNode {
    if (this.state.failure === null) return <><StatusBar hidden /><Today /></>;
    return <View style={{ flex: 1, justifyContent: 'center', padding: 24, backgroundColor: '#0b0d12' }}>
      <Text style={{ color: 'white', fontSize: 20 }}>Quasar couldn't start</Text>
      <Text selectable style={{ color: '#eceff5', marginTop: 12 }}>{this.state.failure}</Text>
    </View>;
  }
}
