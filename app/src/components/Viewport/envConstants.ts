// The environment map and its brightness, shared by both editors and the
// headless thumbnail scene. Kept apart from the R3F viewport modules so the
// headless renderer imports no React or fiber code.
// Prefixed with the deploy base so a GitHub project page (/oversolved/) finds it.
export const ENV_HDR_URL: string = `${import.meta.env.BASE_URL}env.hdr`

export const ENV_INTENSITY = 0.4  // overall 'Image Based Lighting' (IBL) brightness
