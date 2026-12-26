export function onboardingKeys(userId: string | null | undefined) {
  const stage = `caishen:onboarding:${userId ?? ""}`;
  return {
    stage,
    invitation: `${stage}:invitation`,
    categories: `${stage}:categories`,
  };
}

export function clearOnboarding(userId: string | null | undefined) {
  for (const key of Object.values(onboardingKeys(userId)))
    window.sessionStorage.removeItem(key);
}
