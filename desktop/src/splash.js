// The desktop shell calls this with progress and, on failure, what to do next.
window.stintStatus = (state, message, hint) => {
  document.body.dataset.state = state;
  const live = document.getElementById("live");
  if (live) {
    live.setAttribute("role", state === "error" ? "alert" : "status");
    live.setAttribute("aria-live", state === "error" ? "assertive" : "polite");
  }
  document.getElementById("message").textContent = message;
  document.getElementById("hint").textContent = hint;
};
document.body.dataset.state = "working";
