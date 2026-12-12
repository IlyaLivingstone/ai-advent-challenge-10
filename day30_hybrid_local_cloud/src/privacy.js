/**
 * Privacy detector (contract §6). Privacy always wins over the selected mode:
 * a private request never reaches the cloud, not even in cloud-only mode.
 *
 * Rules and regexes are compiled from config/routing.json. The detector scans
 * the full composed prompt (system + history + question + optional context).
 */
export function compilePrivacyRules(routing) {
  const rules = routing?.privacy?.detector?.rules;
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new Error('routing.privacy.detector.rules is missing');
  }
  return rules.map((rule) => {
    try {
      return { id: rule.id, severity: rule.severity, regex: new RegExp(rule.regex, 'iu') };
    } catch (error) {
      throw new Error(`invalid privacy regex for rule ${rule.id}: ${error.message}`);
    }
  });
}

/**
 * @param {string} text full composed prompt
 * @param {{explicitFlag?: boolean, rules: Array<{id: string, regex: RegExp}>}} options
 * @returns {{private: boolean, source: string, rules: string[]}}
 */
export function detectPrivacy(text, options) {
  const input = String(text ?? '').normalize('NFKC');
  const matched = [];
  for (const rule of options.rules) {
    if (rule.regex.test(input)) matched.push(rule.id);
  }
  const explicitFlag = Boolean(options.explicitFlag);
  const detected = matched.length > 0;
  let source = 'none';
  if (explicitFlag && detected) source = 'explicit_flag+detector';
  else if (explicitFlag) source = 'explicit_flag';
  else if (detected) source = 'detector';
  return { private: explicitFlag || detected, source, rules: matched };
}
