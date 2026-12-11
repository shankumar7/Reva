import { registerRootComponent } from 'expo';

// EXPO_PUBLIC_PREVIEW is only set when making the browser preview used for checking the design.
// The check below is replaced by a constant at build time, so the real app never contains the preview code.
const Root = process.env.EXPO_PUBLIC_PREVIEW === '1' ? require('./preview/Preview').default : require('./App').default;

// Woken by a silent push (the app may be closed): collect the waiting messages, so the sender sees "delivered".
// Defined here, at the top of the app, because Android may start only this part of the app, without any screen.
if (process.env.EXPO_PUBLIC_PREVIEW !== '1') require('./src/core/background').registerBackgroundSync();

registerRootComponent(Root);
