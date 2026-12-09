const lightMode = () => {
    const workspace = Blockly;
    workspace.Colours.RootBlock = {
        colour: '#0A1B0A',
        colourSecondary: '#071007',
        colourTertiary: '#39FF14',
    };

    workspace.Colours.Base = {
        colour: '#071007',
        colourSecondary: '#050805',
        colourTertiary: '#087A20',
    };

    workspace.Colours.Special1 = {
        colour: '#071007',
        colourSecondary: '#050805',
        colourTertiary: '#39FF14',
    };

    workspace.Colours.Special2 = {
        colour: '#0A1B0A',
        colourSecondary: '#071007',
        colourTertiary: '#7CFF00',
    };

    workspace.Colours.Special3 = {
        colour: '#071007',
        colourSecondary: '#050805',
        colourTertiary: '#39FF14',
    };

    workspace.Colours.Special4 = {
        colour: '#0A1B0A',
        colourSecondary: '#071007',
        colourTertiary: '#087A20',
    };
};

export const setColors = () => lightMode();
