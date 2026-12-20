// Only the participant holding the exact secret token for a match can read it.
permit (
  principal,
  action == Action::"RevealMatch",
  resource
)
when {
  principal.token == resource.ownerToken
};
