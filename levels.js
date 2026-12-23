/* Up Peak — scenarios */
(function (root) {
  'use strict';
  const bump = (t, c, w) => Math.exp(-((t - c) * (t - c)) / (2 * w * w));
  const LEVELS = [
    { id: 1, tip: "Everyone starts at the same place: try holding cars at the lobby a few seconds so they leave fuller.", par: [12, 19, 40], name: 'Morning Rush', blurb: 'Eight-thirty at Marlowe House. Nearly everyone arrives at the lobby and wants to go up. Twelve floors, three cars.',
      scale: 0.8, floors: 12, cars: 3, duration: 12, seed: 11,
      profile: m => ({ up: 6 + 15 * bump(m, 6, 3), down: 1, inter: 2 }) },
    { id: 2, tip: "Traffic flips direction mid-shift. Cars left high in the building take a long time to answer the lobby — watch the idle-car setting.", par: [23, 35, 70], name: 'Lunch Hour', blurb: 'Half the building heads down to the lobby, then comes back. Floors talk to each other too. Four cars, sixteen floors.',
      scale: 0.8, floors: 16, cars: 4, duration: 14, seed: 23,
      profile: m => ({ up: 4 + 14 * bump(m, 9, 2.2), down: 4 + 16 * bump(m, 3.5, 2.2), inter: 6 + 6 * bump(m, 6.5, 2.5) }) },
    { id: 3, tip: "Down-peak: the calls come from everywhere and all want the bottom. Compare the dispatchers; which ones fill cars sensibly?", par: [33, 50, 100], name: 'Going Home', blurb: 'Five o’clock. Traffic reverses: every floor wants the lobby, and the lobby is the bottom of a very long shaft.',
      scale: 0.8, floors: 18, cars: 4, duration: 14, seed: 37,
      profile: m => ({ up: 1.5, down: 6 + 36 * bump(m, 6, 3.2), inter: 3 }) },
    { id: 4, tip: "Quiet stretches are for resting cars — travel costs. Switching dispatcher as the day changes can beat any single setting.", par: [34, 52, 100], name: 'Mercer Tower', blurb: 'Thirty floors, six cars, a whole working day squeezed into twenty minutes: morning surge, lunch, evening exodus.',
      scale: 0.8, floors: 30, cars: 6, duration: 20, seed: 41,
      floorWeight: f => 1 + f / 30,
      profile: m => ({ up: 3 + 40 * bump(m, 3, 1.8) + 12 * bump(m, 11.5, 1.5), down: 3 + 20 * bump(m, 9, 1.5) + 42 * bump(m, 17, 2), inter: 5 + 10 * bump(m, 10, 2.2) }) },
    { id: 5, tip: "When a car fails its riders get out at the next floor and re-queue. Make sure the remaining cars are not left parked at the top.", par: [26, 40, 80], name: 'Car Trouble', blurb: 'Two of your four cars break down mid-shift, one right at the morning peak. Make do with what is running.',
      scale: 0.8, floors: 16, cars: 4, duration: 14, seed: 59,
      events: [{ t: 3.5, car: 1, dur: 5 }, { t: 6.5, car: 2, dur: 5 }],
      profile: m => ({ up: 5 + 16 * bump(m, 5, 2.5), down: 3 + 8 * bump(m, 10, 2.5), inter: 5 }) },
    { id: 6, tip: "A forty-storey tower is a lot of shaft. Try splitting it into banks, then tune the lobby hold.", par: [25, 36, 70], name: 'Skyline', blurb: 'Forty floors of insurers and a morning that never lets up. Six cars can each reach everywhere — or you can split the tower into banks that serve only their own band of floors.',
      scale: 1, floors: 40, cars: 6, duration: 12, seed: 73,
      profile: m => ({ up: 12 + 16 * bump(m, 6, 3), down: 2, inter: 2 }) }
  ];
  const api = { LEVELS };
  if (typeof module !== 'undefined') module.exports = api; else root.UpLevels = api;
})(typeof window !== 'undefined' ? window : this);
