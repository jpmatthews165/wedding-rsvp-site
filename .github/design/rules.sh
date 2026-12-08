# Claude Code permission rules for the design-change workflow, shared by the
# developer and QA steps. Keep in sync with .github/design/scope.mjs (the guard
# enforces scope.mjs regardless; these stop out-of-scope edits earlier).
EDIT_RULES=(
  # Guest site look
  "Edit(src/site/*.jsx)" "Edit(src/site/sections/*.jsx)" "Edit(src/components/*.jsx)"
  "Edit(src/index.css)" "Edit(tailwind.config.js)"
  "Edit(src/content/schema.js)" "Edit(src/content/defaultContent.js)" "Edit(src/content/theme.js)"
  # Editor features about looks
  "Edit(src/content/fieldStyle.js)" "Edit(src/content/readingOrder.js)" "Edit(src/site/phoneLayout.js)"
  "Edit(src/admin/editor/FormatBar.jsx)" "Edit(src/admin/editor/FontPicker.jsx)" "Edit(src/admin/editor/ThemePanel.jsx)"
  "Edit(src/admin/editor/ImageAdjust.jsx)" "Edit(src/admin/editor/FieldForm.jsx)" "Edit(src/admin/editor/googleFonts.json)"
)
DENY_RULES=(
  "Bash" "WebFetch" "WebSearch"
  "Edit(src/site/PreviewFrame.jsx)" "Edit(src/site/PublicSite.jsx)" "Edit(src/site/sections/useRsvp.js)"
  "Edit(api/**)" "Edit(.github/**)" "Edit(package.json)" "Edit(package-lock.json)" "Edit(firestore.rules)" "Edit(vercel.json)"
  "Edit(src/adminConfig.js)" "Edit(src/firebase.js)" "Edit(src/firebaseConfig.js)"
  "Edit(src/admin/editor/EditorPage.jsx)" "Edit(src/admin/editor/DesignPanel.jsx)" "Edit(src/admin/editor/AssistantPanel.jsx)"
  "Edit(src/admin/editor/CleanupDialog.jsx)" "Edit(src/admin/editor/upload.js)" "Edit(src/admin/editor/ImagePicker.jsx)"
  "Edit(src/admin/pages/**)" "Edit(src/admin/*.jsx)" "Edit(src/admin/*.js)"
  "Edit(src/content/designPending.json)" "Edit(src/content/designPatch.js)"
)
